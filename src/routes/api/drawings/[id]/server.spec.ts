import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { handleGetDrawings, handlePostDrawing } from '../handler';
import { handleDeleteDrawing, handlePatchDrawing } from './handler';

describe('/api/drawings/[id] handlers', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('updates points and/or style via PATCH (200), refreshes updatedAt, and persists across GET', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		let clock = 1_700_000_000_000;
		const service = createDrawingService({ db, now: () => (clock += 1000) });

		const createRes = await handlePostDrawing(
			new Request('http://localhost/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: 1704067200, price: 42000 },
						{ time: 1704240000, price: 44500 }
					],
					style: {
						borderColor: '#2962ff',
						borderOpacity: 1,
						borderWidth: 1,
						fillColor: '#2962ff',
						fillOpacity: 0.2
					}
				})
			}),
			service
		);
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as {
			id: string;
			createdAt: number;
			updatedAt: number;
		};

		// Patch points only
		const patchPointsRes = await handlePatchDrawing(
			created.id,
			new Request(`http://localhost/api/drawings/${created.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					points: [
						{ time: 1704153600, price: 43000 },
						{ time: 1704326400, price: 46000 }
					]
				})
			}),
			service
		);
		expect(patchPointsRes.status).toBe(200);
		const afterPoints = (await patchPointsRes.json()) as {
			id: string;
			points: Array<{ time: number; price: number }>;
			style: { borderColor: string; borderWidth: number; fillOpacity: number };
			createdAt: number;
			updatedAt: number;
		};
		expect(afterPoints.id).toBe(created.id);
		expect(afterPoints.points).toEqual([
			{ time: 1704153600, price: 43000 },
			{ time: 1704326400, price: 46000 }
		]);
		expect(afterPoints.style.borderColor).toBe('#2962ff');
		expect(afterPoints.createdAt).toBe(created.createdAt);
		expect(afterPoints.updatedAt).toBeGreaterThan(created.updatedAt);

		// Patch style partially (preserves untouched style fields)
		const patchStyleRes = await handlePatchDrawing(
			created.id,
			new Request(`http://localhost/api/drawings/${created.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					style: {
						borderColor: '#EF5350',
						borderWidth: 3,
						fillOpacity: 0.45
					}
				})
			}),
			service
		);
		expect(patchStyleRes.status).toBe(200);
		const afterStyle = (await patchStyleRes.json()) as {
			points: Array<{ time: number; price: number }>;
			style: {
				borderColor: string;
				borderOpacity: number;
				borderWidth: number;
				fillColor: string;
				fillOpacity: number;
			};
			updatedAt: number;
		};
		expect(afterStyle.style).toEqual({
			borderColor: '#ef5350',
			borderOpacity: 1,
			borderWidth: 3,
			fillColor: '#2962ff',
			fillOpacity: 0.45
		});
		expect(afterStyle.updatedAt).toBeGreaterThan(afterPoints.updatedAt);

		// Verify persisted via GET
		const listRes = handleGetDrawings(
			new URL('http://localhost/api/drawings?instrument=KRAKEN:BTC/USD'),
			service
		);
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as {
			drawings: Array<{
				id: string;
				points: Array<{ time: number; price: number }>;
				style: { borderColor: string; borderWidth: number; fillOpacity: number };
				updatedAt: number;
			}>;
		};
		expect(listBody.drawings).toHaveLength(1);
		expect(listBody.drawings[0].points).toEqual(afterPoints.points);
		expect(listBody.drawings[0].style.borderColor).toBe('#ef5350');
		expect(listBody.drawings[0].updatedAt).toBe(afterStyle.updatedAt);
	});

	it('returns 400 on invalid PATCH payloads and 404 on unknown IDs', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);
		const service = createDrawingService({ db });

		const createRes = await handlePostDrawing(
			new Request('http://localhost/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: 1704067200, price: 42000 },
						{ time: 1704240000, price: 44500 }
					]
				})
			}),
			service
		);
		const created = (await createRes.json()) as { id: string };

		const invalidPayloads: unknown[] = [
			{},
			{ points: [{ time: 1704067200, price: 42000 }] },
			{
				points: [
					{ time: 1704067200, price: 0 },
					{ time: 1704240000, price: 44500 }
				]
			},
			{
				points: [
					{ time: -10, price: 42000 },
					{ time: 1704240000, price: 44500 }
				]
			},
			{ style: { borderOpacity: 1.2 } },
			{ style: { borderWidth: 0 } },
			{ style: { borderWidth: 5 } },
			{ style: { fillColor: 'blue' } },
			{ style: null }
		];

		for (const payload of invalidPayloads) {
			const res = await handlePatchDrawing(
				created.id,
				new Request(`http://localhost/api/drawings/${created.id}`, {
					method: 'PATCH',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(payload)
				}),
				service
			);
			expect(res.status).toBe(400);
		}

		const malformedJson = await handlePatchDrawing(
			created.id,
			new Request(`http://localhost/api/drawings/${created.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: '{invalid'
			}),
			service
		);
		expect(malformedJson.status).toBe(400);

		const notFoundRes = await handlePatchDrawing(
			'non-existent-id',
			new Request('http://localhost/api/drawings/non-existent-id', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					points: [
						{ time: 1704067200, price: 42000 },
						{ time: 1704240000, price: 44500 }
					]
				})
			}),
			service
		);
		expect(notFoundRes.status).toBe(404);
	});

	it('deletes a Drawing via DELETE (204) and returns 404 for unknown IDs', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);
		const service = createDrawingService({ db });

		const createRes = await handlePostDrawing(
			new Request('http://localhost/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: 1704067200, price: 42000 },
						{ time: 1704240000, price: 44500 }
					]
				})
			}),
			service
		);
		const created = (await createRes.json()) as { id: string };

		const deleteRes = handleDeleteDrawing(created.id, service);
		expect(deleteRes.status).toBe(204);

		// Subsequent DELETE returns 404
		const deleteAgainRes = handleDeleteDrawing(created.id, service);
		expect(deleteAgainRes.status).toBe(404);

		// GET confirms it is gone
		const listRes = handleGetDrawings(
			new URL('http://localhost/api/drawings?instrument=KRAKEN:BTC/USD'),
			service
		);
		const listBody = (await listRes.json()) as { drawings: unknown[] };
		expect(listBody.drawings).toEqual([]);
	});
});
