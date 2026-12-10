import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createDrawingTemplateService } from '#lib/server/drawing-templates/service.ts';
import { handleGetDrawingTemplates, handlePostDrawingTemplate } from './handler';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	type FibonacciRetracementStyle
} from '#lib/types/drawings.ts';
import type { DrawingTemplate } from '#lib/types/drawingTemplates.ts';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDrawingService } from '#lib/server/drawings/service.ts';
import { handleGetDrawings } from '../drawings/handler';

const rectangleStyle = {
	borderColor: '#ab47bc',
	borderOpacity: 0.85,
	borderWidth: 3,
	fillColor: '#26c6da',
	fillOpacity: 0.4
};

function request(body: unknown) {
	return new Request('http://localhost/api/drawing-templates', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

describe('/api/drawing-templates handlers', () => {
	const clients: Array<{ close(): void }> = [];
	const directories: string[] = [];
	function databasePath() {
		const directory = mkdtempSync(join(tmpdir(), 'drawing-templates-'));
		directories.push(directory);
		return join(directory, 'installation.sqlite');
	}
	afterEach(() => {
		clients.splice(0).forEach((client) => client.close());
		directories
			.splice(0)
			.forEach((directory) => rmSync(directory, { recursive: true, force: true }));
	});

	it('saves complete named Rectangle settings shared across independent callers, Pairs and Timeframes', async () => {
		const { db, client } = createDb();
		clients.push(client);
		const writer = createDrawingTemplateService({ db, now: () => 1700000000000 });
		const reader = createDrawingTemplateService({ db });
		const response = await handlePostDrawingTemplate(
			request({
				type: 'rectangle',
				name: '  Support  ',
				style: rectangleStyle
			}),
			writer
		);
		expect(response.status).toBe(201);
		const saved = (await response.json()) as DrawingTemplate<'rectangle'>;
		const { id, ...record } = saved;
		expect(id).toBeTypeOf('string');
		expect(id).not.toBe('');
		expect(record).toEqual({
			type: 'rectangle',
			name: 'Support',
			style: rectangleStyle,
			createdAt: 1700000000000,
			updatedAt: 1700000000000,
			revision: 1
		});
		for (const query of [
			'type=rectangle&pair=BTC-USD&timeframe=1D',
			'type=rectangle&pair=ETH-USD&timeframe=4H'
		]) {
			const listed = handleGetDrawingTemplates(
				new URL(`http://localhost/api/drawing-templates?${query}`),
				reader
			);
			expect(listed.status).toBe(200);
			expect(await listed.json()).toEqual({ type: 'rectangle', templates: [saved] });
		}
	});

	it('round-trips every Fibonacci Drawing Template setting across independent callers and a SQLite reopen with type-scoped names', async () => {
		const path = databasePath();
		const first = createDb(path);
		const second = createDb(path);
		const style: FibonacciRetracementStyle = {
			levels: [
				{ ratio: -0.75, enabled: false, color: '#123456' },
				{ ratio: 2.5, enabled: true, color: '#abcdef' }
			],
			useSingleColor: true,
			singleColor: '#ab47bc',
			lineWidth: 4,
			backgroundOpacity: 0.37,
			showTrendline: false,
			showLabels: false,
			showPrices: false,
			labelFormat: 'percent',
			labelAlign: 'right',
			extendLeft: true,
			extendRight: true,
			reverse: true
		};
		let saved: DrawingTemplate<'fibonacci_retracement'>;
		try {
			const writer = createDrawingTemplateService({ db: first.db });
			const reader = createDrawingTemplateService({ db: second.db });
			const rectangle = await handlePostDrawingTemplate(
				request({ type: 'rectangle', name: 'Extensions', style: rectangleStyle }),
				reader
			);
			expect(rectangle.status).toBe(201);
			const responses = await Promise.all([
				handlePostDrawingTemplate(
					request({ type: 'fibonacci_retracement', name: '  Extensions  ', style }),
					writer
				),
				handlePostDrawingTemplate(
					request({
						type: 'fibonacci_retracement',
						name: ' eXTENSIONS ',
						style: { ...style, lineWidth: 1 }
					}),
					reader
				)
			]);
			expect(responses.map((response) => response.status)).toEqual([201, 409]);
			saved = (await responses[0].json()) as DrawingTemplate<'fibonacci_retracement'>;
			expect(saved).toMatchObject({
				type: 'fibonacci_retracement',
				name: 'Extensions',
				style,
				revision: 1
			});
			for (const query of ['pair=BTC-USD&timeframe=1D', 'pair=ETH-USD&timeframe=1H']) {
				expect(
					await handleGetDrawingTemplates(
						new URL(`http://localhost/api/drawing-templates?type=fibonacci_retracement&${query}`),
						reader
					).json()
				).toEqual({ type: 'fibonacci_retracement', templates: [saved] });
			}
			expect(
				await handleGetDrawingTemplates(
					new URL('http://localhost/api/drawing-templates?type=rectangle'),
					writer
				).json()
			).toEqual({ type: 'rectangle', templates: [await rectangle.json()] });
		} finally {
			first.client.close();
			second.client.close();
		}
		const reopened = createDb(path);
		clients.push(reopened.client);
		expect(
			await handleGetDrawingTemplates(
				new URL('http://localhost/api/drawing-templates?type=fibonacci_retracement'),
				createDrawingTemplateService({ db: reopened.db })
			).json()
		).toEqual({ type: 'fibonacci_retracement', templates: [saved] });
	});

	it('rejects invalid, incomplete or incompatible settings and coordinate-bearing payloads without saving', async () => {
		const { db, client } = createDb();
		clients.push(client);
		const service = createDrawingTemplateService({ db });
		const valid = { type: 'rectangle', name: 'Support', style: rectangleStyle };
		for (const body of [
			null,
			[],
			{ ...valid, name: '   ' },
			{ ...valid, type: 'trendline' },
			{ ...valid, style: {} },
			{ ...valid, style: undefined },
			{ ...valid, style: { ...rectangleStyle, borderOpacity: 2 } },
			{ ...valid, style: DEFAULT_FIBONACCI_RETRACEMENT_STYLE },
			{ ...valid, type: 'fibonacci_retracement' },
			{ ...valid, points: [{ time: 123, price: 42 }] },
			{ ...valid, pair: 'BTC/USD' },
			{ ...valid, timeframe: '1D' },
			{ ...valid, style: { ...rectangleStyle, levels: [] } },
			...[
				{
					...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
					levels: [{ ratio: '0.5', enabled: true, color: '#123456' }]
				},
				{ ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, levels: [{ ratio: 0.5, enabled: true }] },
				{
					...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
					levels: [{ ratio: 0.5, enabled: true, color: 'invalid' }]
				},
				{ ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, lineWidth: 5 },
				{ ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, labelFormat: 'prices' },
				{ ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, showPrices: undefined },
				{ ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, backgroundOpacity: 1.1 },
				{ ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, priceScale: 'log' }
			].map((style) => ({ type: 'fibonacci_retracement', name: 'Extensions', style }))
		]) {
			const response = await handlePostDrawingTemplate(request(body), service);
			expect(response.status, JSON.stringify(body)).toBe(400);
			const error = (await response.json()) as { error: string };
			expect(error.error).toBeTypeOf('string');
			expect(error.error).not.toBe('');
		}
		expect(
			await handleGetDrawingTemplates(
				new URL('http://localhost/api/drawing-templates?type=rectangle'),
				service
			).json()
		).toEqual({ type: 'rectangle', templates: [] });
		expect(
			await handleGetDrawingTemplates(
				new URL('http://localhost/api/drawing-templates?type=fibonacci_retracement'),
				service
			).json()
		).toEqual({ type: 'fibonacci_retracement', templates: [] });
	});

	it('rejects simultaneous whitespace/case name collisions without overwriting and permits the same name for another type', async () => {
		const path = databasePath();
		const { db, client } = createDb(path);
		const other = createDb(path);
		clients.push(client, other.client);
		const first = createDrawingTemplateService({ db });
		const second = createDrawingTemplateService({ db: other.db });
		const responses = await Promise.all([
			handlePostDrawingTemplate(
				request({ type: 'rectangle', name: 'Support', style: rectangleStyle }),
				first
			),
			handlePostDrawingTemplate(
				request({
					type: 'rectangle',
					name: '  sUPPort ',
					style: { ...rectangleStyle, borderWidth: 1 }
				}),
				second
			)
		]);
		expect(responses.map((response) => response.status)).toEqual([201, 409]);
		const conflict = (await responses[1].json()) as { error: string };
		expect(conflict.error).toMatch(/name.*already exists/i);
		const saved = (await responses[0].json()) as DrawingTemplate<'rectangle'>;
		expect(
			await handleGetDrawingTemplates(
				new URL('http://localhost/api/drawing-templates?type=rectangle'),
				second
			).json()
		).toEqual({ type: 'rectangle', templates: [saved] });
		const style = {
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			levels: [
				{ ratio: 0.123, enabled: false, color: '#123456' },
				{ ratio: 2.5, enabled: true, color: '#abcdef' }
			],
			reverse: true,
			showLabels: false,
			extendLeft: true
		};
		const fibonacci = await handlePostDrawingTemplate(
			request({ type: 'fibonacci_retracement', name: 'Support', style }),
			second
		);
		expect(fibonacci.status).toBe(201);
		const savedFibonacci = (await fibonacci.json()) as DrawingTemplate<'fibonacci_retracement'>;
		expect(savedFibonacci.style).toEqual(style);
		expect(
			await handleGetDrawingTemplates(
				new URL('http://localhost/api/drawing-templates?type=fibonacci_retracement'),
				first
			).json()
		).toEqual({ type: 'fibonacci_retracement', templates: [savedFibonacci] });
	});

	it('adds storage to an existing installation without losing Drawings and retains templates after closing and reopening SQLite', async () => {
		const path = databasePath();
		const old = new Database(path);
		old.exec(
			'CREATE TABLE drawings (id TEXT PRIMARY KEY, pair TEXT NOT NULL, type TEXT NOT NULL, points TEXT NOT NULL, style TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)'
		);
		old.prepare('INSERT INTO drawings VALUES (?, ?, ?, ?, ?, ?, ?)').run(
			'existing',
			'BTC/USD',
			'rectangle',
			JSON.stringify([
				{ time: 1704067200, price: 42000 },
				{ time: 1704240000, price: 44500 }
			]),
			JSON.stringify(rectangleStyle),
			1000,
			1000
		);
		old.close();
		const first = createDb(path);
		let saved: DrawingTemplate<'rectangle'>;
		try {
			const response = await handlePostDrawingTemplate(
				request({ type: 'rectangle', name: 'Support', style: rectangleStyle }),
				createDrawingTemplateService({ db: first.db })
			);
			expect(response.status).toBe(201);
			saved = (await response.json()) as DrawingTemplate<'rectangle'>;
		} finally {
			first.client.close();
		}
		const reopened = createDb(path);
		clients.push(reopened.client);
		expect(
			await handleGetDrawingTemplates(
				new URL('http://localhost/api/drawing-templates?type=rectangle'),
				createDrawingTemplateService({ db: reopened.db })
			).json()
		).toEqual({ type: 'rectangle', templates: [saved] });
		expect(
			await handleGetDrawings(
				new URL('http://localhost/api/drawings?pair=BTC-USD'),
				createDrawingService({ db: reopened.db })
			).json()
		).toEqual({
			pair: 'BTC/USD',
			drawings: [
				{
					id: 'existing',
					pair: 'BTC/USD',
					type: 'rectangle',
					points: [
						{ time: 1704067200, price: 42000 },
						{ time: 1704240000, price: 44500 }
					],
					style: rectangleStyle,
					createdAt: 1000,
					updatedAt: 1000
				}
			]
		});
	});

	it('reports malformed JSON and missing or unsupported list types as validation errors', async () => {
		const { db, client } = createDb();
		clients.push(client);
		const service = createDrawingTemplateService({ db });
		for (const query of ['', '?type=trendline']) {
			expect(
				handleGetDrawingTemplates(
					new URL(`http://localhost/api/drawing-templates${query}`),
					service
				).status
			).toBe(400);
		}
		const response = await handlePostDrawingTemplate(
			new Request('http://localhost/api/drawing-templates', { method: 'POST', body: '{broken' }),
			service
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: 'Request body must be valid JSON.' });
	});
});
