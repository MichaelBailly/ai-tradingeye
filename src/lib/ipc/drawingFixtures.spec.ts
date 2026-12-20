import { describe, expect, it } from 'vitest';
import { DEFAULT_DESKTOP_PREFERENCES } from '#lib/preferences/desktop.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type Drawing
} from '#lib/types/drawings.ts';
import { buildDrawingFromCreateInput, buildUpdatedDrawing } from './drawingFixtures.ts';

describe('Drawing IPC fixture builders', () => {
	it('builds complete, discriminated Drawing fixtures from CreateDrawingInput for all Drawing types', () => {
		const rect = buildDrawingFromCreateInput(
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 42000 },
					{ time: 1704240000, price: 44500 }
				],
				style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 3 }
			},
			{
				id: 'rect-1',
				now: 1704240000000,
				defaults: DEFAULT_DESKTOP_PREFERENCES.drawingDefaults
			}
		);

		expect(rect).toEqual({
			id: 'rect-1',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			locked: false,
			points: [
				{ time: 1704067200, price: 42000 },
				{ time: 1704240000, price: 44500 }
			],
			style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 3 },
			createdAt: 1704240000000,
			updatedAt: 1704240000000
		} satisfies Drawing);

		const ray = buildDrawingFromCreateInput(
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'ray',
				locked: true,
				points: [
					{ time: 1704067200, price: 41000 },
					{ time: 1704153600, price: 43000 }
				],
				style: { ...DEFAULT_RAY_STYLE, lineStyle: 'dashed' }
			},
			{ id: 'ray-1', now: 1704240001000 }
		);

		expect(ray).toEqual({
			id: 'ray-1',
			instrument: 'KRAKEN:BTC/USD',
			type: 'ray',
			locked: true,
			points: [
				{ time: 1704067200, price: 41000 },
				{ time: 1704153600, price: 43000 }
			],
			style: { ...DEFAULT_RAY_STYLE, lineStyle: 'dashed' },
			createdAt: 1704240001000,
			updatedAt: 1704240001000
		} satisfies Drawing);

		const fib = buildDrawingFromCreateInput(
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'fibonacci_retracement',
				points: [
					{ time: 1704067200, price: 40000 },
					{ time: 1704326400, price: 48000 }
				],
				style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, reverse: true }
			},
			{ id: 'fib-1', now: 1704240002000 }
		);

		expect(fib).toEqual({
			id: 'fib-1',
			instrument: 'KRAKEN:BTC/USD',
			type: 'fibonacci_retracement',
			locked: false,
			points: [
				{ time: 1704067200, price: 40000 },
				{ time: 1704326400, price: 48000 }
			],
			style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, reverse: true },
			createdAt: 1704240002000,
			updatedAt: 1704240002000
		} satisfies Drawing);
	});

	it('updates Drawing fixtures while preserving discriminator, locked state, points, and style', () => {
		const initial = buildDrawingFromCreateInput(
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 42000 },
					{ time: 1704240000, price: 44500 }
				],
				style: { ...DEFAULT_RECTANGLE_STYLE }
			},
			{ id: 'rect-1', now: 1704240000000 }
		);

		const locked = buildUpdatedDrawing(initial, { locked: true }, 1704240005000);
		expect(locked).toEqual({
			...initial,
			locked: true,
			updatedAt: 1704240005000
		});

		const restyled = buildUpdatedDrawing(
			locked,
			{
				points: [
					{ time: 1704067200, price: 42500 },
					{ time: 1704240000, price: 45000 }
				],
				style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4 }
			},
			1704240009000
		);
		expect(restyled).toEqual({
			...locked,
			points: [
				{ time: 1704067200, price: 42500 },
				{ time: 1704240000, price: 45000 }
			],
			style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4 },
			updatedAt: 1704240009000
		});

		const ray = buildDrawingFromCreateInput(
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'ray',
				points: [
					{ time: 1704067200, price: 41000 },
					{ time: 1704153600, price: 43000 }
				],
				style: { ...DEFAULT_RAY_STYLE }
			},
			{ id: 'ray-1', now: 1704240001000 }
		);
		const updatedRay = buildUpdatedDrawing(
			ray,
			{ style: { ...DEFAULT_RAY_STYLE, lineStyle: 'dotted' }, locked: true },
			1704240006000
		);
		expect(updatedRay).toEqual({
			...ray,
			locked: true,
			style: { ...DEFAULT_RAY_STYLE, lineStyle: 'dotted' },
			updatedAt: 1704240006000
		});

		const fib = buildDrawingFromCreateInput(
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'fibonacci_retracement',
				points: [
					{ time: 1704067200, price: 40000 },
					{ time: 1704326400, price: 48000 }
				],
				style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE }
			},
			{ id: 'fib-1', now: 1704240002000 }
		);
		const updatedFib = buildUpdatedDrawing(
			fib,
			{ style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, reverse: true } },
			1704240007000
		);
		expect(updatedFib).toEqual({
			...fib,
			style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, reverse: true },
			updatedAt: 1704240007000
		});
	});
});
