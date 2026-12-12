import { describe, expect, it } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { createDrawingTemplateService } from '#lib/server/drawing-templates/service.ts';
import { DEFAULT_RAY_STYLE, type RayDrawing } from '#lib/types/drawings.ts';
import { validateCreateDrawingTemplateInput } from '#lib/types/drawingTemplates.ts';
import { handleGetDrawings, handlePostDrawing } from './handler';
import { handlePatchDrawing, handleDeleteDrawing } from './[id]/handler';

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

describe('Ray persistence', () => {
	it('round-trips Rays, ordered anchors and styles through HTTP and SQLite with independent Instruments', async () => {
		const { db, client } = createDb(':memory:');
		try {
			const service = createDrawingService({ db });
			const createdResponse = await handlePostDrawing(
				request({ instrument: 'KRAKEN:BTC/USD', type: 'ray', points }),
				service
			);
			expect(createdResponse.status).toBe(201);
			const created = (await createdResponse.json()) as RayDrawing;
			expect(created.style).toEqual(DEFAULT_RAY_STYLE);
			const reversed = [...points].reverse();
			const patched = await handlePatchDrawing(
				created.id,
				request({
					points: reversed,
					style: { color: '#AABBCC', opacity: 0.3, lineWidth: 4, lineStyle: 'dashed' }
				}),
				service
			);
			expect(patched.status).toBe(200);
			const updated = (await patched.json()) as RayDrawing;
			expect(updated).toMatchObject({
				points: reversed,
				style: { color: '#aabbcc', opacity: 0.3, lineWidth: 4, lineStyle: 'dashed' }
			});
			const reopened = createDrawingService({ db });
			expect(
				await handleGetDrawings(
					new URL('http://localhost/api/drawings?instrument=KRAKEN:BTC/USD'),
					reopened
				).json()
			).toEqual({ instrument: created.instrument, drawings: [updated] });
			expect(reopened.listByInstrument('KRAKEN:ETH/USD')).toEqual([]);
			expect(handleDeleteDrawing(created.id, reopened).status).toBe(204);
			expect(reopened.listByInstrument(created.instrument)).toEqual([]);
		} finally {
			client.close();
		}
	});

	it('rejects coincident stored anchors and invalid styles in creates and updates, allowing vertical Rays', async () => {
		const { db, client } = createDb(':memory:');
		try {
			const service = createDrawingService({ db });
			const created = (await (
				await handlePostDrawing(
					request({ instrument: 'KRAKEN:BTC/USD', type: 'ray', points }),
					service
				)
			).json()) as RayDrawing;
			const invalid = [
				{ points: [points[0], points[0]] },
				{ points: [{ ...points[0], time: points[0].time + 0.1 }, points[0]] },
				{ points: null },
				{ style: null },
				{ style: { color: 'red' } },
				{ style: { opacity: -0.1 } },
				{ style: { opacity: 1.1 } },
				{ style: { lineWidth: 0 } },
				{ style: { lineWidth: 5 } },
				{ style: { lineWidth: 1.5 } },
				{ style: { lineStyle: 'arrows' } }
			];
			for (const patch of invalid) {
				expect(
					(
						await handlePostDrawing(
							request({ instrument: created.instrument, type: 'ray', points, ...patch }),
							service
						)
					).status
				).toBe(400);
				expect((await handlePatchDrawing(created.id, request(patch), service)).status).toBe(400);
			}
			const vertical = [points[0], { ...points[1], time: points[0].time }];
			expect(
				(await handlePatchDrawing(created.id, request({ points: vertical }), service)).status
			).toBe(200);
			expect(service.listByInstrument(created.instrument)[0].points).toEqual(vertical);
		} finally {
			client.close();
		}
	});

	it('stores complete Ray templates independently and enforces type compatibility and stale revisions', () => {
		const { db, client } = createDb(':memory:');
		try {
			const service = createDrawingTemplateService({ db });
			const style = { ...DEFAULT_RAY_STYLE, lineStyle: 'dotted' as const, opacity: 0.4 };
			const template = service.create({ type: 'ray', name: 'Projection', style });
			expect(createDrawingTemplateService({ db }).listByType('ray')).toEqual([template]);
			expect(service.listByType('rectangle')).toEqual([]);
			expect(
				validateCreateDrawingTemplateInput({
					type: 'ray',
					name: 'Bad',
					style: { color: '#ffffff' }
				}).ok
			).toBe(false);
			expect(validateCreateDrawingTemplateInput({ type: 'rectangle', name: 'Bad', style }).ok).toBe(
				false
			);
			const updated = service.overwrite(template.id, template.revision, { ...style, lineWidth: 4 });
			expect(updated.style).toMatchObject({ lineWidth: 4, lineStyle: 'dotted' });
			expect(() => service.delete(template.id, template.revision)).toThrow('changed');
			service.delete(template.id, updated.revision);
			expect(service.listByType('ray')).toEqual([]);
		} finally {
			client.close();
		}
	});
});
