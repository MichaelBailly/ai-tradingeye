import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createDrawingTemplateService } from '#lib/server/drawing-templates/service.ts';
import { DEFAULT_FIBONACCI_RETRACEMENT_STYLE } from '#lib/types/drawings.ts';
import type { CreateDrawingTemplateInput, DrawingTemplate } from '#lib/types/drawingTemplates.ts';
import { handleGetDrawingTemplates, handlePostDrawingTemplate } from '../handler';
import { handlePatchDrawingTemplate } from './handler';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const rectangleStyle = {
	borderColor: '#ab47bc',
	borderOpacity: 0.85,
	borderWidth: 3,
	fillColor: '#26c6da',
	fillOpacity: 0.4
};

function request(body: unknown, method = 'PATCH') {
	return new Request('http://localhost/api/drawing-templates/template', {
		method,
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

const inputs: CreateDrawingTemplateInput[] = [
	{ type: 'rectangle', name: 'Support', style: rectangleStyle },
	{
		type: 'fibonacci_retracement',
		name: 'Support',
		style: {
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			levels: [
				{ ratio: 0.123, enabled: false, color: '#123456' },
				{ ratio: 2.5, enabled: true, color: '#abcdef' }
			],
			reverse: true,
			showLabels: false,
			extendLeft: true
		}
	}
];

describe('/api/drawing-templates/[id] rename handler', () => {
	const clients: Array<{ close(): void }> = [];
	const directories: string[] = [];
	afterEach(() => {
		clients.splice(0).forEach((client) => client.close());
		directories
			.splice(0)
			.forEach((directory) => rmSync(directory, { recursive: true, force: true }));
	});

	it.each(inputs)(
		'persists a renamed $type template with stable identity/settings and an invalidated revision',
		async (input) => {
			const { db, client } = createDb();
			clients.push(client);
			const creator = createDrawingTemplateService({ db, now: () => 1000 });
			const renamer = createDrawingTemplateService({ db, now: () => 2000 });
			const reader = createDrawingTemplateService({ db });
			const created = await handlePostDrawingTemplate(request(input, 'POST'), creator);
			expect(created.status).toBe(201);
			const saved = (await created.json()) as DrawingTemplate;
			const response = await handlePatchDrawingTemplate(
				saved.id,
				request({ name: '  Long-term Support  ' }),
				renamer
			);
			expect(response.status).toBe(200);
			const renamed = { ...saved, name: 'Long-term Support', updatedAt: 2000, revision: 2 };
			expect(await response.json()).toEqual(renamed);
			expect(
				await handleGetDrawingTemplates(
					new URL(`http://localhost/api/drawing-templates?type=${input.type}`),
					reader
				).json()
			).toEqual({ type: input.type, templates: [renamed] });
		}
	);

	it.each(['rename', 'create'])(
		'rejects a conflicting concurrent %s from an independent SQLite caller without replacing either template',
		async (operation) => {
			const directory = mkdtempSync(join(tmpdir(), 'template-rename-'));
			directories.push(directory);
			const first = createDb(join(directory, 'installation.sqlite'));
			const second = createDb(join(directory, 'installation.sqlite'));
			clients.push(first.client, second.client);
			const writer = createDrawingTemplateService({ db: first.db, now: () => 1000 });
			const other = createDrawingTemplateService({ db: second.db, now: () => 2000 });
			const saved = (await (
				await handlePostDrawingTemplate(request(inputs[0], 'POST'), writer)
			).json()) as DrawingTemplate;
			const remaining = (await (
				await handlePostDrawingTemplate(
					request({ ...inputs[0], name: 'Resistance' }, 'POST'),
					writer
				)
			).json()) as DrawingTemplate;
			const responses = await Promise.all([
				handlePatchDrawingTemplate(saved.id, request({ name: '  Zone  ' }), writer),
				operation === 'rename'
					? handlePatchDrawingTemplate(remaining.id, request({ name: 'zONE' }), other)
					: handlePostDrawingTemplate(request({ ...inputs[0], name: 'zONE' }, 'POST'), other)
			]);
			expect(responses.map((response) => response.status)).toEqual([200, 409]);
			expect(await responses[1].json()).toEqual({
				error:
					'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
			});
			const renamed = { ...saved, name: 'Zone', revision: 2 };
			expect(
				await handleGetDrawingTemplates(
					new URL('http://localhost/api/drawing-templates?type=rectangle'),
					other
				).json()
			).toEqual({ type: 'rectangle', templates: [remaining, renamed] });
		}
	);

	it('allows its own normalized name and display casing changes while keeping names independent by Drawing type', async () => {
		const { db, client } = createDb();
		clients.push(client);
		const service = createDrawingTemplateService({ db, now: () => 1000 });
		const saved = (await (
			await handlePostDrawingTemplate(request(inputs[0], 'POST'), service)
		).json()) as DrawingTemplate;
		const fibonacci = (await (
			await handlePostDrawingTemplate(request(inputs[1], 'POST'), service)
		).json()) as DrawingTemplate;
		const otherTypeName = await handlePatchDrawingTemplate(
			fibonacci.id,
			request({ name: 'Resistance' }),
			service
		);
		expect(otherTypeName.status).toBe(200);
		for (const [name, displayName, revision] of [
			['  sUPPort ', 'sUPPort', 2],
			['sUPPort', 'sUPPort', 3],
			['Resistance', 'Resistance', 4]
		] as const) {
			const response = await handlePatchDrawingTemplate(saved.id, request({ name }), service);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ ...saved, name: displayName, revision });
		}
	});

	it('rejects invalid rename payloads and missing IDs without mutating saved settings', async () => {
		const { db, client } = createDb();
		clients.push(client);
		const service = createDrawingTemplateService({ db });
		const saved = (await (
			await handlePostDrawingTemplate(request(inputs[0], 'POST'), service)
		).json()) as DrawingTemplate;
		for (const body of [
			null,
			[],
			{},
			{ name: null },
			{ name: 123 },
			{ name: '' },
			{ name: '   ' },
			{ name: 'New', type: 'fibonacci_retracement' },
			{ name: 'New', style: rectangleStyle },
			{ name: 'New', points: [] }
		]) {
			const response = await handlePatchDrawingTemplate(saved.id, request(body), service);
			expect(response.status, JSON.stringify(body)).toBe(400);
			const error = (await response.json()) as { error: string };
			expect(error.error).toBeTypeOf('string');
		}
		for (const id of ['', '   ']) {
			expect((await handlePatchDrawingTemplate(id, request({ name: 'New' }), service)).status).toBe(
				400
			);
		}
		const malformed = await handlePatchDrawingTemplate(
			saved.id,
			new Request('http://localhost/api/drawing-templates/template', {
				method: 'PATCH',
				body: '{broken'
			}),
			service
		);
		expect(malformed.status).toBe(400);
		expect(await malformed.json()).toEqual({ error: 'Request body must be valid JSON.' });
		expect(
			await handleGetDrawingTemplates(
				new URL('http://localhost/api/drawing-templates?type=rectangle'),
				service
			).json()
		).toEqual({ type: 'rectangle', templates: [saved] });
	});

	it('reports a removed target with refresh guidance rather than claiming success', async () => {
		const { db, client } = createDb();
		clients.push(client);
		const response = await handlePatchDrawingTemplate(
			'removed-by-another-browser',
			request({ name: 'New' }),
			createDrawingTemplateService({ db })
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			error: 'Drawing Template no longer exists. Refresh templates before retrying.'
		});
	});
});
