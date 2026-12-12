import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { handleGetDrawings, handlePostDrawing } from './handler';

describe('/api/drawings handlers', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('persists Rectangles via POST (201) and lists them by normalized Pair ordered by creation time', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		let clock = 1_700_000_000_000;
		const service = createDrawingService({ db, now: () => ++clock });

		const firstRes = await handlePostDrawing(
			new Request('http://localhost/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					instrument: 'kraken:btc-usd',
					type: 'rectangle',
					points: [
						{ time: 1704067200, price: 42000 },
						{ time: 1704240000, price: 44500 }
					],
					style: {
						borderColor: '#2962ff',
						borderOpacity: 1,
						borderWidth: 2,
						fillColor: '#2962ff',
						fillOpacity: 0.2
					}
				})
			}),
			service
		);

		expect(firstRes.status).toBe(201);
		const first = (await firstRes.json()) as {
			id: string;
			instrument: string;
			type: string;
			points: Array<{ time: number; price: number }>;
			style: {
				borderColor: string;
				borderOpacity: number;
				borderWidth: number;
				fillColor: string;
				fillOpacity: number;
			};
			createdAt: number;
			updatedAt: number;
		};
		expect(first.id).toBeTruthy();
		expect(first.instrument).toBe('KRAKEN:BTC/USD');
		expect(first.type).toBe('rectangle');
		expect(first.points).toEqual([
			{ time: 1704067200, price: 42000 },
			{ time: 1704240000, price: 44500 }
		]);
		expect(first.style.borderWidth).toBe(2);
		expect(first.createdAt).toBe(1_700_000_000_001);
		expect(first.updatedAt).toBe(1_700_000_000_001);

		const secondRes = await handlePostDrawing(
			new Request('http://localhost/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					instrument: 'KRAKEN:BTC/USD',
					type: 'rectangle',
					points: [
						{ time: 1704326400, price: 45000 },
						{ time: 1704499200, price: 43000 }
					]
				})
			}),
			service
		);
		expect(secondRes.status).toBe(201);
		const second = (await secondRes.json()) as { id: string; createdAt: number };

		// Create a drawing for a different pair to verify isolation
		const ethRes = await handlePostDrawing(
			new Request('http://localhost/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					instrument: 'KRAKEN:ETH-USD',
					type: 'rectangle',
					points: [
						{ time: 1704067200, price: 2200 },
						{ time: 1704240000, price: 2400 }
					]
				})
			}),
			service
		);
		expect(ethRes.status).toBe(201);

		const listRes = handleGetDrawings(
			new URL('http://localhost/api/drawings?instrument=KRAKEN:BTC-USD'),
			service
		);
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as {
			instrument: string;
			drawings: Array<{ id: string; instrument: string; createdAt: number }>;
		};
		expect(listBody.instrument).toBe('KRAKEN:BTC/USD');
		expect(listBody.drawings.map((d) => d.id)).toEqual([first.id, second.id]);
		expect(listBody.drawings.every((d) => d.instrument === 'KRAKEN:BTC/USD')).toBe(true);
	});

	it('returns 400 when GET omits pair or POST receives invalid payloads', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);
		const service = createDrawingService({ db });

		const missingPair = handleGetDrawings(new URL('http://localhost/api/drawings'), service);
		expect(missingPair.status).toBe(400);

		const invalidBodies: unknown[] = [
			// unsupported type
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'trendline',
				points: [
					{ time: 1704067200, price: 42000 },
					{ time: 1704240000, price: 44000 }
				]
			},
			// non-positive price
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 0 },
					{ time: 1704240000, price: 44000 }
				]
			},
			// negative price
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: -10 },
					{ time: 1704240000, price: 44000 }
				]
			},
			// wrong number of points
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [{ time: 1704067200, price: 42000 }]
			},
			// out-of-range opacity
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 42000 },
					{ time: 1704240000, price: 44000 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1.5,
					borderWidth: 1,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				}
			},
			// out-of-range borderWidth
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 42000 },
					{ time: 1704240000, price: 44000 }
				],
				style: {
					borderColor: '#2962ff',
					borderOpacity: 1,
					borderWidth: 5,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				}
			},
			// invalid hex color
			{
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 42000 },
					{ time: 1704240000, price: 44000 }
				],
				style: {
					borderColor: 'not-a-color',
					borderOpacity: 1,
					borderWidth: 1,
					fillColor: '#2962ff',
					fillOpacity: 0.2
				}
			}
		];

		for (const payload of invalidBodies) {
			const res = await handlePostDrawing(
				new Request('http://localhost/api/drawings', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(payload)
				}),
				service
			);
			expect(res.status).toBe(400);
		}

		const malformedJson = await handlePostDrawing(
			new Request('http://localhost/api/drawings', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: '{bad json'
			}),
			service
		);
		expect(malformedJson.status).toBe(400);
	});
});
