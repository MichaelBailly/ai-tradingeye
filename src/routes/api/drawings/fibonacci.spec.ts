import type { FibonacciRetracementDrawing, DrawingsResponse } from '#lib/types/drawings.ts';
import { describe, expect, it } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { handleGetDrawings, handlePostDrawing } from './handler';
import { handlePatchDrawing, handleDeleteDrawing } from './[id]/handler';
import { loadChartPage } from '../../pageLoad';

const points = [
	{ time: 1704067200, price: 100 },
	{ time: 1704153600, price: 400 }
];
const request = (body: unknown) =>
	new Request('http://localhost/api/drawings', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});

describe('Fibonacci Retracement HTTP / SQLite / SSR', () => {
	it('persists and hydrates mixed Drawings across Timeframes, merges PATCH style, and deletes', async () => {
		const { db, client } = createDb(':memory:');
		try {
			const service = createDrawingService({ db });
			const rectangle = await handlePostDrawing(
				request({ instrument: 'KRAKEN:BTC/USD', type: 'rectangle', points }),
				service
			);
			expect(rectangle.status).toBe(201);
			const response = await handlePostDrawing(
				request({ instrument: 'KRAKEN:BTC-USD', type: 'fibonacci_retracement', points }),
				service
			);
			expect(response.status).toBe(201);
			const created = (await response.json()) as FibonacciRetracementDrawing;
			expect(
				created.style.levels
					.filter((level: { enabled: boolean }) => level.enabled)
					.map((level: { ratio: number }) => level.ratio)
			).toEqual([0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]);
			expect(created.style).toMatchObject({
				lineWidth: 1,
				backgroundOpacity: 0.12,
				showTrendline: true,
				showLabels: true,
				showPrices: true,
				labelAlign: 'left',
				labelFormat: 'values'
			});
			expect(
				created.style.levels.filter((level) => !level.enabled).map((level) => level.ratio)
			).toEqual([1.618, 2.618, 3.618, 4.236]);
			expect(new Set(created.style.levels.map((level) => level.color)).size).toBe(11);
			const patch = await handlePatchDrawing(
				created.id,
				request({
					style: {
						backgroundOpacity: 0.25,
						levels: [{ ratio: -0.272, enabled: true, color: '#AABBCC' }]
					}
				}),
				service
			);
			expect(patch.status).toBe(200);
			expect(await patch.json()).toMatchObject({
				points,
				style: {
					backgroundOpacity: 0.25,
					lineWidth: 1,
					levels: [{ ratio: -0.272, enabled: true, color: '#aabbcc' }]
				}
			});
			const reopened = createDrawingService({ db });
			const listing = (await handleGetDrawings(
				new URL('http://localhost/api/drawings?instrument=KRAKEN:BTC-USD'),
				reopened
			).json()) as DrawingsResponse;
			expect(listing.drawings.map((d: { type: string }) => d.type).sort()).toEqual([
				'fibonacci_retracement',
				'rectangle'
			]);
			for (const tf of ['1D', '1W']) {
				const page = await loadChartPage(
					new URL(`http://localhost/?instrument=KRAKEN:BTC-USD&tf=${tf}`),
					{
						drawingService: reopened,
						instrumentService: {
							getInstruments: () =>
								Promise.resolve({ instruments: [], stale: false, syncedAt: 0 })
						},
						candleService: {
							getCandles: () =>
								Promise.resolve({
									instrument: 'KRAKEN:BTC/USD',
									timeframe: '1D' as const,
									candles: [],
									stale: false
								})
						}
					}
				);
				expect(page.drawings).toEqual(listing.drawings);
			}
			expect(handleDeleteDrawing(created.id, reopened).status).toBe(204);
			const remaining = (await handleGetDrawings(
				new URL('http://localhost/api/drawings?instrument=KRAKEN:BTC-USD'),
				reopened
			).json()) as DrawingsResponse;
			expect(remaining.drawings).toHaveLength(1);
		} finally {
			client.close();
		}
	});
	it('validates every style field through POST and PATCH, accepting 24 levels and negative ratios', async () => {
		const { db, client } = createDb(':memory:');
		try {
			const service = createDrawingService({ db });
			const levels = Array.from({ length: 24 }, (_, i) => ({
				ratio: i - 12,
				enabled: true,
				color: '#AABBCC'
			}));
			const response = await handlePostDrawing(
				request({
					instrument: 'KRAKEN:BTC/USD',
					type: 'fibonacci_retracement',
					points,
					style: { levels }
				}),
				service
			);
			expect(response.status).toBe(201);
			const drawing = (await response.json()) as FibonacciRetracementDrawing;
			expect(drawing.style.levels).toHaveLength(24);
			expect(drawing.style.levels[0]).toEqual({ ratio: -12, enabled: true, color: '#aabbcc' });
			const invalidStyles = [
				null,
				[],
				{ levels: {} },
				{ levels: [...levels, levels[0]] },
				{ levels: [{ ratio: '0.5', enabled: true, color: '#ffffff' }] },
				{ levels: [{ ratio: null, enabled: true, color: '#ffffff' }] },
				{ levels: [{ ratio: 0.5, enabled: 1, color: '#ffffff' }] },
				{ levels: [{ ratio: 0.5, enabled: true, color: 'red' }] },
				{ singleColor: '#fff' },
				{ lineWidth: 0 },
				{ lineWidth: 5 },
				{ lineWidth: 1.5 },
				{ backgroundOpacity: -0.01 },
				{ backgroundOpacity: 0.51 },
				{ labelFormat: 'decimal' },
				{ labelAlign: 'center' },
				...[
					'useSingleColor',
					'showTrendline',
					'showLabels',
					'showPrices',
					'extendLeft',
					'extendRight',
					'reverse'
				].map((key) => ({ [key]: 'true' }))
			];
			for (const style of invalidStyles) {
				expect(
					(
						await handlePostDrawing(
							request({
								instrument: 'KRAKEN:BTC/USD',
								type: 'fibonacci_retracement',
								points,
								style
							}),
							service
						)
					).status
				).toBe(400);
				expect((await handlePatchDrawing(drawing.id, request({ style }), service)).status).toBe(
					400
				);
			}
			expect(service.getById(drawing.id)).toEqual(drawing);
			for (const invalidPoints of [
				[],
				[points[0]],
				[{ ...points[0], price: 0 }, points[1]],
				[{ ...points[0], time: -1 }, points[1]]
			]) {
				expect(
					(
						await handlePostDrawing(
							request({
								instrument: 'KRAKEN:BTC/USD',
								type: 'fibonacci_retracement',
								points: invalidPoints
							}),
							service
						)
					).status
				).toBe(400);
				expect(
					(await handlePatchDrawing(drawing.id, request({ points: invalidPoints }), service)).status
				).toBe(400);
			}
			const updated = await handlePatchDrawing(
				drawing.id,
				request({ points: [points[1], points[0]], style: { showPrices: false } }),
				service
			);
			expect(await updated.json()).toMatchObject({
				points: [points[1], points[0]],
				style: { levels: drawing.style.levels, showPrices: false }
			});
		} finally {
			client.close();
		}
	});
});
