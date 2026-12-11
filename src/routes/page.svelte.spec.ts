import './layout.css';
import { page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import {
	configureKrakenWsDefaults,
	resetKrakenWsDefaults,
	type WebSocketFactory,
	type WebSocketLike
} from '#lib/live/krakenWs.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RECTANGLE_STYLE
} from '#lib/types/drawings.ts';
import type {
	CreateDrawingTemplateInput,
	DrawingTemplate,
	DrawingStyleByType
} from '#lib/types/drawingTemplates.ts';
import type {
	FibonacciRetracementStyle,
	Drawing,
	DrawingsResponse,
	RectangleDrawing,
	FibonacciRetracementDrawing
} from '#lib/types/drawings.ts';
import type { Candle, CandlesResponse, Pair, Timeframe } from '#lib/types/market.ts';
import Page from './+page.svelte';
// These component tests run without an initialized SvelteKit router. Exercise the
// URL helper's History API fallback without importing the router's global patches.
vi.mock('$app/navigation', () => ({
	goto: vi.fn(() => Promise.reject(new Error('Router is not initialized')))
}));

const RSI_STORAGE_KEY = 'tradingeye:rsi';

class FakeBrowserWebSocket implements WebSocketLike {
	readyState = 0;
	readonly url: string;
	readonly sent: string[] = [];
	private listeners = new Map<string, Set<(event: unknown) => void>>();

	constructor(url: string) {
		this.url = url;
	}

	send(data: string): void {
		this.sent.push(data);
	}

	close(): void {
		this.readyState = 3;
		this.emit('close', {});
	}

	addEventListener(type: string, listener: (event: unknown) => void): void {
		let set = this.listeners.get(type);
		if (!set) {
			set = new Set();
			this.listeners.set(type, set);
		}
		set.add(listener);
	}

	removeEventListener(type: string, listener: (event: unknown) => void): void {
		this.listeners.get(type)?.delete(listener);
	}

	open(): void {
		this.readyState = 1;
		this.emit('open', {});
	}

	pushMessage(payload: unknown): void {
		const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
		this.emit('message', { data });
	}

	drop(): void {
		this.readyState = 3;
		this.emit('close', {});
	}

	private emit(type: string, event: unknown): void {
		for (const listener of this.listeners.get(type) ?? []) {
			listener(event);
		}
	}
}

function createFakeWsHarness(): {
	sockets: FakeBrowserWebSocket[];
	webSocketFactory: WebSocketFactory;
} {
	const sockets: FakeBrowserWebSocket[] = [];
	const webSocketFactory: WebSocketFactory = (url) => {
		const ws = new FakeBrowserWebSocket(url);
		sockets.push(ws);
		return ws;
	};
	return { sockets, webSocketFactory };
}

function makeCandles(stepSeconds: number, count = 30): Candle[] {
	const baseTime = 1704067200;
	return Array.from({ length: count }, (_, i) => ({
		openTime: baseTime + i * stepSeconds,
		open: 42000 + i * 100,
		high: 42500 + i * 100,
		low: 41800 + i * 100,
		close: 42300 + i * 100,
		volume: 1000 + i * 10,
		isClosed: i < count - 1
	}));
}

const INITIAL_CANDLES: Candle[] = [
	{
		openTime: 1704067200,
		open: 42000,
		high: 43000,
		low: 41500,
		close: 42800,
		volume: 1200,
		isClosed: true
	}
];

const DOGE_CANDLES: Candle[] = [
	{
		openTime: 1704067200,
		open: 0.14123,
		high: 0.14891,
		low: 0.13905,
		close: 0.14652,
		volume: 950000,
		isClosed: true
	}
];

const SAMPLE_PAIRS: Pair[] = [
	{
		id: 'XXBTZUSD',
		displayName: 'BTC/USD',
		base: 'BTC',
		quote: 'USD',
		wsSymbol: 'BTC/USD',
		priceDecimals: 1,
		volumeDecimals: 8
	},
	{
		id: 'XETHZUSD',
		displayName: 'ETH/USD',
		base: 'ETH',
		quote: 'USD',
		wsSymbol: 'ETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'DOGEUSD',
		displayName: 'DOGE/USD',
		base: 'DOGE',
		quote: 'USD',
		wsSymbol: 'DOGE/USD',
		priceDecimals: 5,
		volumeDecimals: 8
	}
];

describe('+page.svelte (Pair switching, Timeframes & URL sync)', () => {
	const hosts: HTMLDivElement[] = [];
	const originalUrl = window.location.href;

	afterEach(() => {
		resetKrakenWsDefaults();
		localStorage.removeItem(RSI_STORAGE_KEY);
		localStorage.removeItem('tradingeye:bollinger');
		localStorage.removeItem('tradingeye:rectangle-style');
		localStorage.removeItem('tradingeye:fibonacci-retracement-style');
		vi.useRealTimers();
		vi.restoreAllMocks();
		window.history.replaceState(window.history.state, '', originalUrl);
		while (hosts.length > 0) {
			hosts.pop()?.remove();
		}
	});

	function rectangleTemplateInstallation() {
		return drawingTemplateInstallation('rectangle');
	}

	function drawingTemplateInstallation<T extends Drawing['type']>(type: T) {
		const candles = makeCandles(86400, 40);
		const installation = {
			templates: [] as DrawingTemplate[],
			saves: [] as CreateDrawingTemplateInput[],
			renames: [] as Array<{ id: string; name: string }>,
			placements: [] as Drawing[],
			drawings: new Map<string, Extract<Drawing, { type: T }>>(),
			loadFailure: false,
			saveFailure: 0,
			renameFailure: 0,
			renameGate: null as Promise<void> | null,
			loadGate: null as Promise<void> | null,
			saveGate: null as Promise<void> | null,
			drawingGate: null as Promise<void> | null,
			drawingFailures: 0,
			mutations: [] as Array<{ id: string; method: string; body: Record<string, unknown> }>,
			mutationGate: null as Promise<void> | null,
			mutationFailure: false
		};
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = new URL(
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
				window.location.origin
			);
			const method = init?.method ?? 'GET';
			const body =
				typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
			if (url.pathname.startsWith('/api/drawing-templates/') && method === 'PATCH') {
				const id = decodeURIComponent(url.pathname.split('/').at(-1)!);
				const name = body.name as string;
				installation.renames.push({ id, name });
				await installation.renameGate;
				if (installation.renameFailure === 500)
					return new Response('Request failed', { status: 500 });
				if (installation.renameFailure)
					return Response.json(
						{
							error:
								'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
						},
						{ status: installation.renameFailure }
					);
				const index = installation.templates.findIndex((template) => template.id === id);
				if (index < 0)
					return Response.json(
						{ error: 'Drawing Template no longer exists. Refresh templates before retrying.' },
						{ status: 404 }
					);
				const template = installation.templates[index];
				const renamed = {
					...template,
					name: name.trim(),
					revision: template.revision + 1,
					updatedAt: 2000
				};
				installation.templates[index] = renamed;
				return Response.json(renamed);
			}
			if (url.pathname === '/api/drawing-templates') {
				if (method === 'POST') {
					const saved = body as CreateDrawingTemplateInput;
					installation.saves.push(saved);
					await installation.saveGate;
					if (installation.saveFailure)
						return Response.json(
							{
								error:
									installation.saveFailure === 409
										? 'A Drawing Template with this name already exists. Choose another name.'
										: 'Unable to save Drawing Template. Please retry.'
							},
							{ status: installation.saveFailure }
						);
					const template: DrawingTemplate = {
						...saved,
						name: saved.name.trim(),
						id: `template-${installation.saves.length}`,
						createdAt: 1000,
						updatedAt: 1000,
						revision: 1
					};
					installation.templates.push(template);
					return Response.json(template, { status: 201 });
				}
				await installation.loadGate;
				if (installation.loadFailure)
					return Response.json(
						{ error: 'Unable to load Drawing Templates. Refresh to retry.' },
						{ status: 500 }
					);
				return Response.json({
					type: url.searchParams.get('type'),
					templates: installation.templates.filter(
						(template) => template.type === url.searchParams.get('type')
					)
				});
			}
			if (url.pathname.startsWith('/api/drawing-templates/')) {
				const id = decodeURIComponent(url.pathname.split('/').at(-1)!);
				installation.mutations.push({ id, method, body });
				await installation.mutationGate;
				if (installation.mutationFailure)
					return Response.json(
						{ error: 'Unable to change Drawing Template. Please retry.' },
						{ status: 500 }
					);
				const index = installation.templates.findIndex((template) => template.id === id);
				if (index < 0)
					return Response.json(
						{ error: 'Drawing Template no longer exists. Refresh templates and retry.' },
						{ status: 404 }
					);
				const template = installation.templates[index];
				if (body.revision !== template.revision)
					return Response.json(
						{ error: 'Drawing Template changed. Refresh templates and retry.' },
						{ status: 409 }
					);
				if (method === 'DELETE') {
					installation.templates.splice(index, 1);
					return new Response(null, { status: 204 });
				}
				const updated = {
					...template,
					style: body.style,
					revision: template.revision + 1,
					updatedAt: 2000
				} as DrawingTemplate;
				installation.templates[index] = updated;
				return Response.json(updated);
			}

			if (url.pathname.startsWith('/api/drawings/') && method === 'PATCH') {
				const id = url.pathname.split('/').at(-1)!;
				await installation.drawingGate;
				if (installation.drawingFailures > 0) {
					installation.drawingFailures--;
					return Response.json({ error: 'Drawing save failed' }, { status: 500 });
				}
				const drawing = {
					...installation.drawings.get(id)!,
					...body,
					updatedAt: 2000
				} as Extract<Drawing, { type: T }>;
				installation.drawings.set(id, drawing);
				return Response.json(drawing);
			}
			if (url.pathname === '/api/drawings' && method === 'POST') {
				const drawing = { ...body, id: 'placed', createdAt: 1000, updatedAt: 1000 } as Drawing;
				installation.placements.push(drawing);
				return Response.json(drawing, { status: 201 });
			}
			return Response.json({ error: 'Unexpected request' }, { status: 404 });
		});
		configureKrakenWsDefaults({ webSocketFactory: createFakeWsHarness().webSocketFactory });
		async function mount(
			id = 'source',
			pair = 'BTC/USD',
			timeframe: Timeframe = '1D',
			style: DrawingStyleByType[T] = structuredClone(
				type === 'rectangle' ? DEFAULT_RECTANGLE_STYLE : DEFAULT_FIBONACCI_RETRACEMENT_STYLE
			) as DrawingStyleByType[T]
		) {
			const drawing = {
				id,
				pair,
				type,
				points: [
					{ time: candles[20].openTime, price: candles[39].high + 200 },
					{ time: candles[30].openTime, price: candles[39].low - 200 }
				],
				style,
				createdAt: 1000,
				updatedAt: 1000
			} as Extract<Drawing, { type: T }>;
			installation.drawings.set(id, drawing);
			const host = document.createElement('div');
			host.style.cssText = 'width:1000px;height:800px';
			document.body.appendChild(host);
			hosts.push(host);
			const mounted = await render(Page, {
				target: host,
				props: {
					data: {
						pair,
						timeframe,
						candles,
						drawings: [drawing],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			const canvas = host.querySelector<HTMLCanvasElement>('[data-testid="candlestick-canvas"]')!;
			const bounds = canvas.getBoundingClientRect();
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: bounds.left + bounds.width - 76 - (47 - 20 + 0.5) * 10,
					clientY: bounds.top + (bounds.height - 28) / 2,
					bubbles: true
				})
			);
			await expect
				.element(
					page.getByRole('dialog', {
						name: type === 'rectangle' ? 'Rectangle Settings' : 'Fibonacci Retracement Settings'
					})
				)
				.toBeVisible();
			return { host, canvas, bounds, mounted, drawing };
		}
		return { installation, mount };
	}

	const completeFibonacciTemplateStyle: FibonacciRetracementStyle = {
		levels: [
			{ ratio: 0.123, enabled: false, color: '#123456' },
			{ ratio: 2.5, enabled: true, color: '#abcdef' }
		],
		useSingleColor: true,
		singleColor: '#ab47bc',
		lineWidth: 3,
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

	it('saves displayed Fibonacci Drawing Template settings before autosave and completely applies them across Pairs and Timeframes', async () => {
		const rectangleDefaults = JSON.stringify({ ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4 });
		localStorage.setItem('tradingeye:rectangle-style', rectangleDefaults);
		const { installation, mount } = drawingTemplateInstallation('fibonacci_retracement');
		installation.templates = [
			{
				id: 'rectangle-only',
				type: 'rectangle',
				name: 'Rectangle only',
				style: DEFAULT_RECTANGLE_STYLE,
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			}
		];
		let finishDrawingSave!: () => void;
		installation.drawingGate = new Promise((resolve) => {
			finishDrawingSave = resolve;
		});
		const source = await mount('source', 'BTC/USD', '1D', completeFibonacciTemplateStyle);
		await expect
			.element(page.getByText('No Drawing Templates yet. Save the current settings to create one.'))
			.toBeVisible();
		expect(source.host.querySelector('option[value="rectangle-only"]')).toBeNull();
		await page
			.getByRole('textbox', { name: 'Drawing Template name', exact: true })
			.fill('  Extensions  ');
		await page.getByRole('tab', { name: 'Coordinates', exact: true }).click();
		await page
			.getByRole('textbox', { name: 'Point 1 price', exact: true })
			.fill('invalid staged coordinate');
		await page.getByRole('tab', { name: 'Levels', exact: true }).click();
		await page.getByRole('spinbutton', { name: 'Level 1 ratio', exact: true }).fill('0.321');
		// Switching back to Style blurs and commits the valid level edit; the Drawing request remains blocked.
		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		await page.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect
			.element(page.getByRole('option', { name: 'Extensions', exact: true }))
			.toBeInTheDocument();
		const expected = {
			...completeFibonacciTemplateStyle,
			levels: [
				{ ratio: 0.321, enabled: false, color: '#123456' },
				{ ratio: 2.5, enabled: true, color: '#abcdef' }
			]
		};
		expect(installation.saves).toEqual([
			{ type: 'fibonacci_retracement', name: 'Extensions', style: expected }
		]);
		expect(installation.drawings.get('source')).toEqual(source.drawing);
		finishDrawingSave();
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await expect.poll(() => installation.drawings.get('source')?.style).toEqual(expected);
		expect(installation.drawings.get('source')?.points).toEqual(source.drawing.points);
		await source.mounted.unmount();
		// Independent browser preferences do not carry the named collection.
		localStorage.removeItem('tradingeye:fibonacci-retracement-style');
		const target = await mount('target', 'ETH/USD', '4H');
		let finishTemplateSave!: () => void;
		installation.drawingGate = new Promise((resolve) => {
			finishTemplateSave = resolve;
		});
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('template-1');
		expect(installation.drawings.get('target')).toEqual(target.drawing);
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect
			.element(page.getByRole('checkbox', { name: 'Reverse', exact: true }))
			.toBeChecked();
		await page.getByRole('tab', { name: 'Levels', exact: true }).click();
		await expect
			.element(page.getByRole('spinbutton', { name: 'Level 1 ratio', exact: true }))
			.toHaveValue(0.321);
		expect(target.host.querySelector('[aria-label="Level 3 ratio"]')).toBeNull();
		await expect
			.element(page.getByRole('checkbox', { name: 'Level 1 enabled', exact: true }))
			.not.toBeChecked();
		expect(installation.drawings.get('target')).toEqual(target.drawing);
		expect(
			JSON.parse(localStorage.getItem('tradingeye:fibonacci-retracement-style') ?? '{}')
		).toEqual(expected);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		finishTemplateSave();
		await expect
			.poll(() => installation.drawings.get('target'))
			.toEqual({ ...target.drawing, style: expected, updatedAt: 2000 });
		expect(
			JSON.parse(localStorage.getItem('tradingeye:fibonacci-retracement-style') ?? '{}')
		).toEqual(expected);
		expect(localStorage.getItem('tradingeye:rectangle-style')).toBe(rectangleDefaults);
		await page.getByRole('button', { name: 'Fibonacci Retracement Settings', exact: true }).click();
		await page.getByRole('tab', { name: 'Levels', exact: true }).click();
		await expect
			.element(page.getByRole('spinbutton', { name: 'Level 2 ratio', exact: true }))
			.toHaveValue(2.5);
	}, 30_000);

	it('keeps Fibonacci Drawing Template levels independent, refreshes snapshots on reopen and restores defaults for future Drawings', async () => {
		const { installation, mount } = drawingTemplateInstallation('fibonacci_retracement');
		installation.templates = [
			{
				id: 'extensions',
				name: 'Extensions',
				type: 'fibonacci_retracement',
				style: structuredClone(completeFibonacciTemplateStyle),
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			}
		];
		const source = await mount();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('extensions');
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect
			.poll(() => installation.drawings.get('source')?.style)
			.toEqual(completeFibonacciTemplateStyle);
		await page.getByRole('tab', { name: 'Levels', exact: true }).click();
		await page.getByRole('spinbutton', { name: 'Level 1 ratio', exact: true }).fill('0.9');
		await page.getByRole('checkbox', { name: 'Level 1 enabled', exact: true }).click();
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await expect
			.poll(() => installation.drawings.get('source')?.style.levels[0])
			.toEqual({ ratio: 0.9, enabled: true, color: '#123456' });
		expect(installation.templates[0].style).toEqual(completeFibonacciTemplateStyle);
		await source.mounted.unmount();
		const target = await mount('target', 'ETH/USD');
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('extensions');
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect
			.poll(() => installation.drawings.get('target')?.style)
			.toEqual(completeFibonacciTemplateStyle);
		// An already-open dialog keeps its loaded snapshot until refreshed.
		installation.templates[0] = {
			...installation.templates[0],
			type: 'fibonacci_retracement',
			style: { ...completeFibonacciTemplateStyle, lineWidth: 4 },
			revision: 2
		};
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect
			.poll(() => installation.drawings.get('target')?.style)
			.toEqual(completeFibonacciTemplateStyle);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page.getByRole('button', { name: 'Fibonacci Retracement Settings', exact: true }).click();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('extensions');
		expect(installation.drawings.get('target')?.style).toEqual(completeFibonacciTemplateStyle);
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect.poll(() => installation.drawings.get('target')?.style.lineWidth).toBe(4);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await target.mounted.unmount();
		const restored = await mount('restored', 'ETH/USD', '1H');
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page
			.getByRole('button', { name: 'Fibonacci Retracement tool (Alt+F)', exact: true })
			.click();
		await new Promise((resolve) => requestAnimationFrame(resolve));
		const bounds = restored.canvas.getBoundingClientRect();
		for (const [pointerId, x, y] of [
			[71, 220, 140],
			[72, 360, 250]
		]) {
			for (const type of ['pointerdown', 'pointerup']) {
				restored.canvas.dispatchEvent(
					new PointerEvent(type, {
						pointerId,
						button: 0,
						clientX: bounds.left + x,
						clientY: bounds.top + y,
						bubbles: true
					})
				);
			}
		}
		await expect.poll(() => installation.placements.length).toBe(1);
		expect(installation.placements[0].style).toEqual({
			...completeFibonacciTemplateStyle,
			lineWidth: 4
		});
		expect(installation.drawings.get('source')?.style.levels[0]).toEqual({
			ratio: 0.9,
			enabled: true,
			color: '#123456'
		});
	}, 30_000);

	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'captures %s settings edited during overwrite confirmation before Drawing autosave completes',
		async (type) => {
			const { installation, mount } = drawingTemplateInstallation(type);
			const metadata = {
				id: 'support',
				name: 'Support',
				revision: 7,
				createdAt: 1000,
				updatedAt: 1000
			};
			const saved: DrawingTemplate =
				type === 'rectangle'
					? { ...metadata, type, style: { ...DEFAULT_RECTANGLE_STYLE } }
					: {
							...metadata,
							type,
							style: { ...structuredClone(completeFibonacciTemplateStyle), lineWidth: 1 }
						};
			installation.templates = [saved];
			let finishDrawingSave!: () => void;
			installation.drawingGate = new Promise((resolve) => {
				finishDrawingSave = resolve;
			});
			const { drawing } = await mount('source', 'BTC/USD', '1D', saved.style);
			await page
				.getByRole('combobox', { name: 'Drawing Template', exact: true })
				.selectOptions('support');
			await page.getByRole('button', { name: 'Overwrite template', exact: true }).click();
			await expect
				.element(
					page.getByRole('alertdialog', {
						name: 'Overwrite Drawing Template “Support”?',
						exact: true
					})
				)
				.toBeVisible();
			if (type === 'rectangle') {
				await page.getByRole('button', { name: '4px', exact: true }).click();
			} else {
				await page.getByRole('button', { name: '4px', exact: true }).click();
				await page.getByRole('tab', { name: 'Levels', exact: true }).click();
				await page.getByRole('spinbutton', { name: 'Level 1 ratio', exact: true }).fill('0.321');
				await page.getByRole('tab', { name: 'Style', exact: true }).click();
			}
			const expected =
				type === 'rectangle'
					? { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4 }
					: {
							...completeFibonacciTemplateStyle,
							lineWidth: 4,
							levels: [
								{ ratio: 0.321, enabled: false, color: '#123456' },
								{ ratio: 2.5, enabled: true, color: '#abcdef' }
							]
						};
			await page.getByRole('button', { name: 'Confirm overwrite', exact: true }).click();
			await expect.element(page.getByText('Drawing Template “Support” overwritten.')).toBeVisible();
			expect(installation.mutations).toEqual([
				{ id: 'support', method: 'PUT', body: { revision: 7, style: expected } }
			]);
			expect(installation.templates[0]).toEqual({
				...saved,
				style: expected,
				revision: 8,
				updatedAt: 2000
			});
			expect(installation.drawings.get('source')).toEqual(drawing);
			finishDrawingSave();
			await page.getByRole('button', { name: 'Close settings', exact: true }).click();
			await expect.poll(() => installation.drawings.get('source')?.style).toEqual(expected);
			expect(installation.drawings.get('source')?.points).toEqual(drawing.points);
		}
	);

	it('overwrites every current Fibonacci setting including disabled levels and deletes the template without changing applied copies or defaults', async () => {
		const { installation, mount } = drawingTemplateInstallation('fibonacci_retracement');
		const saved: DrawingTemplate<'fibonacci_retracement'> = {
			id: 'extensions',
			name: 'Extensions',
			type: 'fibonacci_retracement',
			style: structuredClone(completeFibonacciTemplateStyle),
			revision: 1,
			createdAt: 1000,
			updatedAt: 1000
		};
		installation.templates = [saved];
		const source = await mount();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('extensions');
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect
			.poll(() => installation.drawings.get('source')?.style)
			.toEqual(completeFibonacciTemplateStyle);
		const previouslyStyled = structuredClone(installation.drawings.get('source'));
		await source.mounted.unmount();
		const replacement: FibonacciRetracementStyle = {
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			levels: [{ ratio: 3.14, enabled: false, color: '#123456' }],
			lineWidth: 4
		};
		let finishDrawingSave!: () => void;
		installation.drawingGate = new Promise((resolve) => {
			finishDrawingSave = resolve;
		});
		const editor = await mount('editor', 'ETH/USD', '4H', replacement);
		await page.getByRole('tab', { name: 'Levels', exact: true }).click();
		await page.getByRole('spinbutton', { name: 'Level 1 ratio', exact: true }).fill('2.75');
		await page.getByRole('tab', { name: 'Coordinates', exact: true }).click();
		await page
			.getByRole('textbox', { name: 'Point 1 price', exact: true })
			.fill('invalid staged coordinate');
		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		const expected = {
			...replacement,
			levels: [{ ratio: 2.75, enabled: false, color: '#123456' }]
		};
		const defaults = localStorage.getItem('tradingeye:fibonacci-retracement-style');
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('extensions');
		await page.getByRole('button', { name: 'Overwrite template', exact: true }).click();
		await page.getByRole('button', { name: 'Confirm overwrite', exact: true }).click();
		await expect
			.element(page.getByText('Drawing Template “Extensions” overwritten.'))
			.toBeVisible();
		expect(installation.mutations).toEqual([
			{ id: 'extensions', method: 'PUT', body: { revision: 1, style: expected } }
		]);
		expect(installation.templates[0]).toEqual({
			...saved,
			style: expected,
			revision: 2,
			updatedAt: 2000
		});
		expect(installation.drawings.get('source')).toEqual(previouslyStyled);
		expect(installation.drawings.get('editor')).toEqual(editor.drawing);
		expect(localStorage.getItem('tradingeye:fibonacci-retracement-style')).toBe(defaults);
		await page.getByRole('button', { name: 'Delete template', exact: true }).click();
		await page.getByRole('button', { name: 'Confirm delete', exact: true }).click();
		await expect
			.element(page.getByText('No Drawing Templates yet. Save the current settings to create one.'))
			.toBeVisible();
		expect(installation.mutations[1]).toEqual({
			id: 'extensions',
			method: 'DELETE',
			body: { revision: 2 }
		});
		expect(installation.drawings.get('source')).toEqual(previouslyStyled);
		expect(localStorage.getItem('tradingeye:fibonacci-retracement-style')).toBe(defaults);
		finishDrawingSave();
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await expect.poll(() => installation.drawings.get('editor')?.style).toEqual(expected);
		expect(installation.drawings.get('editor')?.points).toEqual(editor.drawing.points);
	}, 30_000);

	it('confirms the selected Drawing Template before overwriting pending settings or deleting, refreshes after success and preserves Drawings and defaults', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		const support: DrawingTemplate<'rectangle'> = {
			id: 'support',
			type: 'rectangle',
			name: 'Support',
			style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 3 },
			revision: 1,
			createdAt: 1000,
			updatedAt: 1000
		};
		const resistance: DrawingTemplate<'rectangle'> = {
			...support,
			id: 'resistance',
			name: 'Resistance',
			style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4 }
		};
		installation.templates = [support, resistance];
		const source = await mount();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('support');
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect
			.poll(() => installation.drawings.get(source.drawing.id)?.style)
			.toEqual(support.style);
		const previouslyStyled = structuredClone(installation.drawings.get(source.drawing.id));
		await source.mounted.unmount();
		let finishDrawingSave!: () => void;
		installation.drawingGate = new Promise((resolve) => {
			finishDrawingSave = resolve;
		});
		const current = await mount('current');
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('resistance');
		await page.getByRole('button', { name: '2px', exact: true }).click();
		const fill = page.getByTestId('settings-fill-opacity').element() as HTMLInputElement;
		fill.value = '63';
		fill.dispatchEvent(new Event('input', { bubbles: true }));
		await expect.element(page.getByTestId('settings-fill-opacity-value')).toHaveTextContent('63%');
		await page
			.getByRole('textbox', { name: 'Price 1', exact: true })
			.fill('invalid staged coordinate');
		const expected = { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 2, fillOpacity: 0.63 };
		const defaults = localStorage.getItem('tradingeye:rectangle-style');
		for (const action of ['Overwrite', 'Delete']) {
			await page.getByRole('button', { name: `${action} template`, exact: true }).click();
			await expect
				.element(
					page.getByRole('alertdialog', {
						name: `${action} Drawing Template “Resistance”?`,
						exact: true
					})
				)
				.toBeVisible();
			expect(installation.mutations).toHaveLength(0);
			await page.getByRole('button', { name: 'Cancel', exact: true }).click();
			expect(installation.templates).toEqual([support, resistance]);
		}
		await page.getByRole('button', { name: 'Overwrite template', exact: true }).click();
		await page.getByRole('button', { name: 'Confirm overwrite', exact: true }).click();
		await expect
			.element(page.getByText('Drawing Template “Resistance” overwritten.'))
			.toBeVisible();
		expect(installation.mutations).toEqual([
			{ id: 'resistance', method: 'PUT', body: { revision: 1, style: expected } }
		]);
		expect(installation.templates[0]).toEqual(support);
		expect(installation.templates[1]).toEqual({
			...resistance,
			style: expected,
			updatedAt: 2000,
			revision: 2
		});
		expect(installation.drawings.get('source')).toEqual(previouslyStyled);
		expect(installation.drawings.get('current')).toEqual(current.drawing);
		expect(localStorage.getItem('tradingeye:rectangle-style')).toBe(defaults);
		await page.getByRole('button', { name: 'Delete template', exact: true }).click();
		await page.getByRole('button', { name: 'Confirm delete', exact: true }).click();
		await expect.element(page.getByText('Drawing Template “Resistance” deleted.')).toBeVisible();
		expect(installation.mutations[1]).toEqual({
			id: 'resistance',
			method: 'DELETE',
			body: { revision: 2 }
		});
		await expect
			.element(page.getByRole('option', { name: 'Resistance', exact: true }))
			.not.toBeInTheDocument();
		expect(installation.drawings.get('source')).toEqual(previouslyStyled);
		expect(localStorage.getItem('tradingeye:rectangle-style')).toBe(defaults);
		finishDrawingSave();
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await expect.poll(() => installation.drawings.get('current')?.style).toEqual(expected);
		expect(installation.drawings.get('current')?.points).toEqual(current.drawing.points);
	}, 30_000);

	it.each(['overwrite', 'delete'] as const)(
		'rejects %s when another browser changes or removes the target during confirmation and requires refresh',
		async (action) => {
			const { installation, mount } = rectangleTemplateInstallation();
			const support: DrawingTemplate<'rectangle'> = {
				id: 'support',
				type: 'rectangle',
				name: 'Support',
				style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 3 },
				revision: 1,
				createdAt: 1000,
				updatedAt: 1000
			};
			installation.templates = [support];
			const { drawing } = await mount();
			await page
				.getByRole('combobox', { name: 'Drawing Template', exact: true })
				.selectOptions('support');
			const defaults = localStorage.getItem('tradingeye:rectangle-style');
			const label = action === 'overwrite' ? 'Overwrite' : 'Delete';
			await page.getByRole('button', { name: `${label} template`, exact: true }).click();
			await expect
				.element(page.getByRole('combobox', { name: 'Drawing Template', exact: true }))
				.toBeDisabled();
			await expect
				.element(page.getByRole('button', { name: 'Rename template', exact: true }))
				.toBeDisabled();
			// The confirmation keeps the loaded revision even if the server changes now.
			const newer: DrawingTemplate<'rectangle'> = {
				...support,
				revision: 2,
				style: { ...support.style, fillOpacity: 0.9 }
			};
			installation.templates = [newer];
			await page.getByRole('button', { name: `Confirm ${action}`, exact: true }).click();
			await expect
				.element(page.getByText('Drawing Template changed. Refresh templates and retry.'))
				.toBeVisible();
			expect(installation.mutations).toHaveLength(1);
			expect(installation.mutations[0].body.revision).toBe(1);
			expect(installation.templates).toEqual([newer]);
			expect(installation.drawings.get(drawing.id)).toEqual(drawing);
			expect(localStorage.getItem('tradingeye:rectangle-style')).toBe(defaults);
			// Refresh is explicit; opening the next confirmation uses the fetched revision.
			await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
			await page.getByRole('button', { name: `${label} template`, exact: true }).click();
			installation.templates = [];
			await page.getByRole('button', { name: `Confirm ${action}`, exact: true }).click();
			await expect
				.element(page.getByText('Drawing Template no longer exists. Refresh templates and retry.'))
				.toBeVisible();
			expect(installation.mutations).toHaveLength(2);
			expect(installation.mutations[1].body.revision).toBe(2);
			await expect
				.element(
					page.getByText(
						`Drawing Template “Support” ${action === 'overwrite' ? 'overwritten' : 'deleted'}.`
					)
				)
				.not.toBeInTheDocument();
			await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
			await expect
				.element(
					page.getByText('No Drawing Templates yet. Save the current settings to create one.')
				)
				.toBeVisible();
			expect(installation.mutations).toHaveLength(2);
		}
	);

	it.each(['overwrite', 'delete'] as const)(
		'keeps failed %s retryable, suppresses duplicate confirmations and distinguishes success from a failed refresh',
		async (action) => {
			const { installation, mount } = rectangleTemplateInstallation();
			const support: DrawingTemplate<'rectangle'> = {
				id: 'support',
				type: 'rectangle',
				name: 'Support',
				style: { ...DEFAULT_RECTANGLE_STYLE },
				revision: 1,
				createdAt: 1000,
				updatedAt: 1000
			};
			installation.templates = [support];
			await mount();
			await page
				.getByRole('combobox', { name: 'Drawing Template', exact: true })
				.selectOptions('support');
			const label = action === 'overwrite' ? 'Overwrite' : 'Delete';
			installation.mutationFailure = true;
			await page.getByRole('button', { name: `${label} template`, exact: true }).click();
			await page.getByRole('button', { name: `Confirm ${action}`, exact: true }).click();
			await expect
				.element(page.getByText('Unable to change Drawing Template. Please retry.'))
				.toBeVisible();
			expect(installation.templates).toEqual([support]);
			installation.mutationFailure = false;
			let finishMutation!: () => void;
			installation.mutationGate = new Promise((resolve) => {
				finishMutation = resolve;
			});
			await page.getByRole('button', { name: `${label} template`, exact: true }).click();
			const confirm = page
				.getByRole('button', { name: `Confirm ${action}`, exact: true })
				.element();
			confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			confirm.dispatchEvent(new MouseEvent('click', { bubbles: true }));
			await expect
				.element(page.getByRole('button', { name: `Confirm ${action}`, exact: true }))
				.toBeDisabled();
			expect(installation.mutations).toHaveLength(2);
			installation.loadFailure = true;
			finishMutation();
			await expect
				.element(
					page.getByText(
						`Drawing Template “Support” ${action === 'overwrite' ? 'overwritten' : 'deleted'}.`
					)
				)
				.toBeVisible();
			await expect
				.element(page.getByText('Unable to load Drawing Templates. Refresh to retry.'))
				.toBeVisible();
			installation.loadFailure = false;
			await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
			if (action === 'delete')
				await expect
					.element(
						page.getByText('No Drawing Templates yet. Save the current settings to create one.')
					)
					.toBeVisible();
			else
				await expect
					.element(page.getByRole('option', { name: 'Support', exact: true }))
					.toBeInTheDocument();
			expect(installation.mutations).toHaveLength(2);
		}
	);
	it('renames a Fibonacci Drawing Template through the inherited controls without applying settings or changing either type of defaults', async () => {
		const rectangleDefaults = JSON.stringify({ ...DEFAULT_RECTANGLE_STYLE, borderWidth: 3 });
		const fibonacciDefaults = JSON.stringify({
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			lineWidth: 4
		});
		localStorage.setItem('tradingeye:rectangle-style', rectangleDefaults);
		localStorage.setItem('tradingeye:fibonacci-retracement-style', fibonacciDefaults);
		const { installation, mount } = drawingTemplateInstallation('fibonacci_retracement');
		installation.templates = [
			{
				id: 'extensions',
				name: 'Extensions',
				type: 'fibonacci_retracement',
				style: structuredClone(completeFibonacciTemplateStyle),
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			}
		];
		const { drawing } = await mount();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('extensions');
		await page.getByRole('button', { name: 'Rename template', exact: true }).click();
		await page
			.getByRole('textbox', { name: 'New Drawing Template name', exact: true })
			.fill('Custom Extensions');
		await page.getByRole('button', { name: 'Save name', exact: true }).click();
		await expect
			.element(page.getByText('Drawing Template renamed to “Custom Extensions”.'))
			.toBeVisible();
		await expect
			.element(page.getByRole('option', { name: 'Custom Extensions', exact: true }))
			.toBeInTheDocument();
		expect(installation.drawings.get(drawing.id)).toEqual(drawing);
		expect(localStorage.getItem('tradingeye:rectangle-style')).toBe(rectangleDefaults);
		expect(localStorage.getItem('tradingeye:fibonacci-retracement-style')).toBe(fibonacciDefaults);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page.getByRole('button', { name: 'Fibonacci Retracement Settings', exact: true }).click();
		await expect
			.element(page.getByRole('option', { name: 'Custom Extensions', exact: true }))
			.toBeInTheDocument();
		expect(installation.drawings.get(drawing.id)).toEqual(drawing);
	});

	it('renames a selected Drawing Template, refreshes the persisted name and leaves Drawings and both types of defaults untouched', async () => {
		const rectangleDefaults = JSON.stringify({ ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4 });
		const fibonacciDefaults = JSON.stringify({
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			lineWidth: 3
		});
		localStorage.setItem('tradingeye:rectangle-style', rectangleDefaults);
		localStorage.setItem('tradingeye:fibonacci-retracement-style', fibonacciDefaults);
		const { installation, mount } = rectangleTemplateInstallation();
		installation.templates = [
			{
				id: 'support',
				type: 'rectangle',
				name: 'Support',
				style: { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 2 },
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			}
		];
		const { drawing, mounted } = await mount();
		await expect
			.element(page.getByRole('button', { name: 'Rename template', exact: true }))
			.toBeDisabled();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('support');
		await page.getByRole('button', { name: 'Rename template', exact: true }).click();
		await expect
			.element(page.getByRole('textbox', { name: 'New Drawing Template name', exact: true }))
			.toHaveValue('Support');
		await page
			.getByRole('textbox', { name: 'New Drawing Template name', exact: true })
			.fill('  Long-term Support  ');
		await page.getByRole('button', { name: 'Save name', exact: true }).click();
		await expect
			.element(page.getByText('Drawing Template renamed to “Long-term Support”.'))
			.toBeVisible();
		await expect
			.element(page.getByRole('option', { name: 'Long-term Support', exact: true }))
			.toBeInTheDocument();
		await expect
			.element(page.getByRole('combobox', { name: 'Drawing Template', exact: true }))
			.toHaveValue('support');
		await expect
			.element(page.getByRole('button', { name: '1px', exact: true }))
			.toHaveAttribute('aria-pressed', 'true');
		expect(installation.drawings.get(drawing.id)).toEqual(drawing);
		expect(localStorage.getItem('tradingeye:rectangle-style')).toBe(rectangleDefaults);
		expect(localStorage.getItem('tradingeye:fibonacci-retracement-style')).toBe(fibonacciDefaults);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page.getByRole('button', { name: 'Rectangle settings', exact: true }).click();
		await expect
			.element(page.getByRole('option', { name: 'Long-term Support', exact: true }))
			.toBeInTheDocument();
		await mounted.unmount();
		const { canvas } = await mount('other-browser');
		await expect
			.element(page.getByRole('option', { name: 'Long-term Support', exact: true }))
			.toBeInTheDocument();
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page.getByRole('button', { name: 'Rectangle tool (Alt+R)', exact: true }).click();
		await new Promise((resolve) => requestAnimationFrame(resolve));
		const bounds = canvas.getBoundingClientRect();
		for (const [pointerId, x, y] of [
			[61, 220, 140],
			[62, 360, 250]
		]) {
			for (const event of ['pointerdown', 'pointerup']) {
				canvas.dispatchEvent(
					new PointerEvent(event, {
						pointerId,
						button: 0,
						clientX: bounds.left + x,
						clientY: bounds.top + y,
						bubbles: true
					})
				);
			}
		}
		await expect.poll(() => installation.placements.length).toBe(1);
		expect(installation.placements[0].style).toEqual({
			...DEFAULT_RECTANGLE_STYLE,
			borderWidth: 4
		});
	});

	it('allows correction and cancellation after invalid names, conflicts and rename request failures, and prevents duplicate in-flight renames', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		await mount();
		await page.getByRole('textbox', { name: 'Drawing Template name', exact: true }).fill('Support');
		await page.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect.element(page.getByText('Drawing Template “Support” saved.')).toBeVisible();
		await page.getByRole('button', { name: 'Rename template', exact: true }).click();
		const name = page.getByRole('textbox', { name: 'New Drawing Template name', exact: true });
		for (const label of [
			'Overwrite template',
			'Delete template',
			'Apply template',
			'Save as template'
		]) {
			await expect.element(page.getByRole('button', { name: label, exact: true })).toBeDisabled();
		}
		await name.fill('   ');
		await page.getByRole('button', { name: 'Save name', exact: true }).click();
		await expect.element(page.getByText('Drawing Template name must not be empty.')).toBeVisible();
		expect(installation.renames).toHaveLength(0);
		await name.fill('Resistance');
		installation.renameFailure = 409;
		await page.getByRole('button', { name: 'Save name', exact: true }).click();
		await expect
			.element(
				page.getByText(
					'A Drawing Template with this name already exists for this Drawing type. Choose another name.'
				)
			)
			.toBeVisible();
		await expect.element(name).toHaveValue('Resistance');
		installation.renameFailure = 500;
		await page.getByRole('button', { name: 'Save name', exact: true }).click();
		await expect
			.element(page.getByText('Unable to rename Drawing Template. Please retry.'))
			.toBeVisible();
		await expect.element(page.getByText(/Drawing Template renamed to/)).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('option', { name: 'Support', exact: true }))
			.toBeInTheDocument();
		await page.getByRole('button', { name: 'Cancel rename', exact: true }).click();
		expect(installation.renames).toHaveLength(2);
		await page.getByRole('button', { name: 'Rename template', exact: true }).click();
		await expect.element(name).toHaveValue('Support');
		await name.fill('Confirmed Support');
		installation.renameFailure = 0;
		let finishRename!: () => void;
		installation.renameGate = new Promise((resolve) => {
			finishRename = resolve;
		});
		const form = name.element().closest('form')!;
		form.requestSubmit();
		form.requestSubmit();
		await expect
			.element(page.getByRole('button', { name: 'Renaming…', exact: true }))
			.toBeDisabled();
		await expect
			.element(page.getByRole('button', { name: 'Refresh templates', exact: true }))
			.toBeDisabled();
		await expect
			.element(page.getByRole('button', { name: 'Cancel rename', exact: true }))
			.toBeDisabled();
		expect(installation.renames).toHaveLength(3);
		finishRename();
		await expect
			.element(page.getByText('Drawing Template renamed to “Confirmed Support”.'))
			.toBeVisible();
		await expect
			.element(page.getByRole('option', { name: 'Confirmed Support', exact: true }))
			.toBeInTheDocument();
	});

	it('reports a removed Drawing Template with refresh guidance and clears the stale selection on refresh', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		await mount();
		await page.getByRole('textbox', { name: 'Drawing Template name', exact: true }).fill('Support');
		await page.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect.element(page.getByText('Drawing Template “Support” saved.')).toBeVisible();
		installation.templates = [];
		await expect
			.element(page.getByRole('option', { name: 'Support', exact: true }))
			.toBeInTheDocument();
		await page.getByRole('button', { name: 'Rename template', exact: true }).click();
		await page
			.getByRole('textbox', { name: 'New Drawing Template name', exact: true })
			.fill('New Support');
		await page.getByRole('button', { name: 'Save name', exact: true }).click();
		await expect
			.element(
				page.getByText('Drawing Template no longer exists. Refresh templates before retrying.')
			)
			.toBeVisible();
		await expect.element(page.getByText(/Drawing Template renamed to/)).not.toBeInTheDocument();
		await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
		await expect
			.element(page.getByText('No Drawing Templates yet. Save the current settings to create one.'))
			.toBeVisible();
		await expect
			.element(page.getByRole('textbox', { name: 'New Drawing Template name', exact: true }))
			.not.toBeInTheDocument();
	});

	it('distinguishes a persisted rename from a failed collection refresh and reloads the name without repeating the mutation', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		await mount();
		await page.getByRole('textbox', { name: 'Drawing Template name', exact: true }).fill('Support');
		await page.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect.element(page.getByText('Drawing Template “Support” saved.')).toBeVisible();
		await page.getByRole('button', { name: 'Rename template', exact: true }).click();
		await page
			.getByRole('textbox', { name: 'New Drawing Template name', exact: true })
			.fill('Long-term Support');
		installation.loadFailure = true;
		await page.getByRole('button', { name: 'Save name', exact: true }).click();
		await expect
			.element(page.getByText('Drawing Template renamed to “Long-term Support”.'))
			.toBeVisible();
		await expect
			.element(page.getByText('Unable to load Drawing Templates. Refresh to retry.'))
			.toBeVisible();
		installation.loadFailure = false;
		await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
		await expect
			.element(page.getByRole('option', { name: 'Long-term Support', exact: true }))
			.toBeInTheDocument();
		expect(installation.renames).toHaveLength(1);
		installation.templates[0] = {
			...installation.templates[0],
			name: 'Renamed elsewhere',
			revision: 3
		};
		await expect
			.element(page.getByRole('option', { name: 'Long-term Support', exact: true }))
			.toBeInTheDocument();
		await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
		await expect
			.element(page.getByRole('option', { name: 'Renamed elsewhere', exact: true }))
			.toBeInTheDocument();
	});

	it('saves current Rectangle settings as a Drawing Template and applies its complete independent snapshot on another Pair after remount', async () => {
		localStorage.removeItem('tradingeye:rectangle-style');
		const fibonacciDefaults = JSON.stringify({
			...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
			lineWidth: 4
		});
		localStorage.setItem('tradingeye:fibonacci-retracement-style', fibonacciDefaults);
		const { installation, mount } = rectangleTemplateInstallation();
		const source = await mount();
		await expect
			.element(page.getByText('No Drawing Templates yet. Save the current settings to create one.'))
			.toBeVisible();
		await page.getByRole('button', { name: '3px', exact: true }).click();
		const fill = page.getByTestId('settings-fill-opacity').element() as HTMLInputElement;
		fill.value = '47';
		fill.dispatchEvent(new Event('input', { bubbles: true }));
		await page
			.getByRole('textbox', { name: 'Price 1', exact: true })
			.fill('invalid staged coordinate');
		await page
			.getByRole('textbox', { name: 'Drawing Template name', exact: true })
			.fill('  Support  ');
		await page.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect
			.element(page.getByRole('option', { name: 'Support', exact: true }))
			.toBeInTheDocument();
		const expected = {
			borderColor: '#2962ff',
			borderOpacity: 1,
			borderWidth: 3,
			fillColor: '#2962ff',
			fillOpacity: 0.47
		};
		expect(installation.saves).toEqual([{ type: 'rectangle', name: 'Support', style: expected }]);
		expect(installation.drawings.get('source')?.points).toEqual(source.drawing.points);
		await source.mounted.unmount();
		const target = await mount('target', 'ETH/USD', '4H');
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('template-1');
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect.poll(() => installation.drawings.get('target')?.style).toEqual(expected);
		expect(installation.drawings.get('target')).toEqual({
			...target.drawing,
			style: expected,
			updatedAt: 2000
		});
		await expect
			.element(page.getByRole('button', { name: '3px', exact: true }))
			.toHaveAttribute('aria-pressed', 'true');
		expect(JSON.parse(localStorage.getItem('tradingeye:rectangle-style') ?? '{}')).toEqual(
			expected
		);
		expect(localStorage.getItem('tradingeye:fibonacci-retracement-style')).toBe(fibonacciDefaults);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		expect(installation.drawings.get('target')?.style).toEqual(expected);
		localStorage.removeItem('tradingeye:rectangle-style');
		localStorage.removeItem('tradingeye:fibonacci-retracement-style');
	});

	it('keeps Drawing Template snapshots independent, refreshes on reopen, and passes applied defaults to the next Rectangle', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		const savedStyle = {
			borderColor: '#ab47bc',
			borderOpacity: 0.85,
			borderWidth: 3,
			fillColor: '#26c6da',
			fillOpacity: 0.4
		};
		installation.templates = [
			{
				type: 'rectangle',
				name: 'Support',
				id: 'support',
				style: savedStyle,
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			},
			{
				type: 'fibonacci_retracement',
				name: 'Fibonacci only',
				id: 'fib',
				style: DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			}
		];
		const { host, canvas, drawing } = await mount();
		await expect
			.element(page.getByRole('option', { name: 'Support', exact: true }))
			.toBeInTheDocument();
		expect(host.querySelector('option[value="fib"]')).toBeNull();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('support');
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect.poll(() => installation.drawings.get(drawing.id)?.style).toEqual(savedStyle);
		await page.getByRole('button', { name: '1px', exact: true }).click();
		await expect.poll(() => installation.drawings.get(drawing.id)?.style.borderWidth).toBe(1);
		expect(installation.templates[0].style).toEqual(savedStyle);
		// Another browser changes the saved record. This dialog retains its loaded snapshot.
		installation.templates[0] = {
			...installation.templates[0],
			type: 'rectangle',
			style: { ...savedStyle, borderWidth: 4 },
			revision: 2
		};
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect.poll(() => installation.drawings.get(drawing.id)?.style).toEqual(savedStyle);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page.getByRole('button', { name: 'Rectangle settings', exact: true }).click();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('support');
		// Selecting the refreshed record does not restyle the Drawing.
		expect(installation.drawings.get(drawing.id)?.style).toEqual(savedStyle);
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect.poll(() => installation.drawings.get(drawing.id)?.style.borderWidth).toBe(4);
		expect(installation.drawings.get(drawing.id)?.points).toEqual(drawing.points);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await page.getByRole('button', { name: 'Rectangle tool (Alt+R)', exact: true }).click();
		await new Promise((resolve) => requestAnimationFrame(resolve));
		const placementBounds = canvas.getBoundingClientRect();
		for (const [pointerId, x, y] of [
			[61, 220, 140],
			[62, 360, 250]
		]) {
			canvas.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId,
					button: 0,
					clientX: placementBounds.left + x,
					clientY: placementBounds.top + y,
					bubbles: true
				})
			);
			canvas.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId,
					button: 0,
					clientX: placementBounds.left + x,
					clientY: placementBounds.top + y,
					bubbles: true
				})
			);
		}
		await expect.poll(() => installation.placements.length).toBe(1);
		expect(installation.placements[0].style).toEqual({ ...savedStyle, borderWidth: 4 });
	});

	it('captures displayed settings in a Drawing Template while Drawing autosave is pending, excluding staged coordinates', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		let finishDrawingSave!: () => void;
		installation.drawingGate = new Promise((resolve) => {
			finishDrawingSave = resolve;
		});
		const { drawing } = await mount();
		await page
			.getByRole('textbox', { name: 'Drawing Template name', exact: true })
			.fill('Pending settings');
		await page.getByRole('textbox', { name: 'Price 1', exact: true }).fill('99999');
		const fill = page.getByTestId('settings-fill-opacity').element() as HTMLInputElement;
		fill.value = '63';
		fill.dispatchEvent(new Event('input', { bubbles: true }));
		await expect.element(page.getByTestId('settings-fill-opacity-value')).toHaveTextContent('63%');
		await page.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect.poll(() => installation.templates.length).toBe(1);
		expect(installation.saves).toEqual([
			{
				name: 'Pending settings',
				type: 'rectangle',
				style: { ...DEFAULT_RECTANGLE_STYLE, fillOpacity: 0.63 }
			}
		]);
		expect(installation.drawings.get(drawing.id)).toEqual(drawing);
		finishDrawingSave();
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		await expect.poll(() => installation.drawings.get(drawing.id)?.style.fillOpacity).toBe(0.63);
		expect(installation.drawings.get(drawing.id)?.points).toEqual(drawing.points);
	});

	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'makes %s Drawing Template loading, validation, duplicate names and request failures retryable and prevents duplicate in-flight saves',
		async (type) => {
			const { installation, mount } = drawingTemplateInstallation(type);
			let finishLoad!: () => void;
			installation.loadGate = new Promise((resolve) => {
				finishLoad = resolve;
			});
			installation.loadFailure = true;
			await mount();
			await expect.element(page.getByText('Loading Drawing Templates…')).toBeVisible();
			await expect
				.element(page.getByRole('button', { name: 'Save as template', exact: true }))
				.toBeDisabled();
			finishLoad();
			await expect
				.element(page.getByText('Unable to load Drawing Templates. Refresh to retry.'))
				.toBeVisible();
			installation.loadFailure = false;
			await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
			await expect
				.element(
					page.getByText('No Drawing Templates yet. Save the current settings to create one.')
				)
				.toBeVisible();
			await page.getByRole('textbox', { name: 'Drawing Template name', exact: true }).fill('   ');
			await page.getByRole('button', { name: 'Save as template', exact: true }).click();
			await expect
				.element(page.getByText('Drawing Template name must not be empty.'))
				.toBeVisible();
			expect(installation.saves).toHaveLength(0);
			await page
				.getByRole('textbox', { name: 'Drawing Template name', exact: true })
				.fill('Support');
			installation.saveFailure = 409;
			await page.getByRole('button', { name: 'Save as template', exact: true }).click();
			await expect
				.element(
					page.getByText('A Drawing Template with this name already exists. Choose another name.')
				)
				.toBeVisible();
			await expect
				.element(page.getByRole('textbox', { name: 'Drawing Template name', exact: true }))
				.toHaveValue('Support');
			expect(installation.templates).toHaveLength(0);
			installation.saveFailure = 500;
			await page.getByRole('button', { name: 'Save as template', exact: true }).click();
			await expect
				.element(page.getByText('Unable to save Drawing Template. Please retry.'))
				.toBeVisible();
			installation.saveFailure = 0;
			let finishSave!: () => void;
			installation.saveGate = new Promise((resolve) => {
				finishSave = resolve;
			});
			const form = page
				.getByRole('textbox', { name: 'Drawing Template name', exact: true })
				.element()
				.closest('form')!;
			form.requestSubmit();
			form.requestSubmit();
			await expect
				.element(page.getByRole('button', { name: 'Saving…', exact: true }))
				.toBeDisabled();
			expect(installation.saves).toHaveLength(3);
			finishSave();
			await expect.element(page.getByText('Drawing Template “Support” saved.')).toBeVisible();
			await expect
				.element(page.getByRole('option', { name: 'Support', exact: true }))
				.toBeInTheDocument();
			expect(installation.templates).toHaveLength(1);
		}
	);

	it('distinguishes a saved Drawing Template from a failed collection refresh and retries loading without resaving', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		await mount();
		await expect
			.element(page.getByText('No Drawing Templates yet. Save the current settings to create one.'))
			.toBeVisible();
		installation.loadFailure = true;
		await page.getByRole('textbox', { name: 'Drawing Template name', exact: true }).fill('Support');
		await page.getByRole('button', { name: 'Save as template', exact: true }).click();
		await expect.element(page.getByText('Drawing Template “Support” saved.')).toBeVisible();
		await expect
			.element(page.getByText('Unable to load Drawing Templates. Refresh to retry.'))
			.toBeVisible();
		await expect
			.element(page.getByRole('textbox', { name: 'Drawing Template name', exact: true }))
			.toHaveValue('');
		installation.loadFailure = false;
		await page.getByRole('button', { name: 'Refresh templates', exact: true }).click();
		await expect
			.element(page.getByRole('option', { name: 'Support', exact: true }))
			.toBeInTheDocument();
		expect(installation.saves).toHaveLength(1);
	});

	it('applies every Drawing Template setting even when an earlier pending Drawing edit fails', async () => {
		const { installation, mount } = rectangleTemplateInstallation();
		let finishDrawingSave!: () => void;
		installation.drawingGate = new Promise((resolve) => {
			finishDrawingSave = resolve;
		});
		installation.drawingFailures = 1;
		const style = { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4, fillOpacity: 0.4 };
		installation.templates = [
			{
				id: 'support',
				name: 'Support',
				type: 'rectangle',
				style,
				createdAt: 1000,
				updatedAt: 1000,
				revision: 1
			}
		];
		const { drawing } = await mount();
		await page.getByRole('button', { name: '4px', exact: true }).click();
		await page
			.getByRole('combobox', { name: 'Drawing Template', exact: true })
			.selectOptions('support');
		await page.getByRole('button', { name: 'Apply template', exact: true }).click();
		await expect.element(page.getByTestId('settings-fill-opacity-value')).toHaveTextContent('40%');
		expect(JSON.parse(localStorage.getItem('tradingeye:rectangle-style') ?? '{}')).toEqual(style);
		await page.getByRole('button', { name: 'Close settings', exact: true }).click();
		finishDrawingSave();
		await expect
			.element(page.getByTestId('drawing-update-error'))
			.toHaveTextContent('Unable to save Drawing changes.');
		await expect.poll(() => installation.drawings.get(drawing.id)?.style).toEqual(style);
		expect(installation.drawings.get(drawing.id)?.points).toEqual(drawing.points);
	});

	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'retains existing %s persistence-error behavior when applying a Drawing Template fails',
		async (type) => {
			const { installation, mount } = drawingTemplateInstallation(type);
			const style =
				type === 'rectangle'
					? { ...DEFAULT_RECTANGLE_STYLE, borderWidth: 4, fillOpacity: 0.4 }
					: structuredClone(completeFibonacciTemplateStyle);
			installation.templates = [
				{
					id: 'support',
					name: 'Support',
					type,
					style,
					createdAt: 1000,
					updatedAt: 1000,
					revision: 1
				} as DrawingTemplate
			];
			installation.drawingFailures = 1;
			const { drawing } = await mount();
			await page
				.getByRole('combobox', { name: 'Drawing Template', exact: true })
				.selectOptions('support');
			await page.getByRole('button', { name: 'Apply template', exact: true }).click();
			await expect
				.element(page.getByTestId('drawing-update-error'))
				.toHaveTextContent('Unable to save Drawing changes.');
			await expect
				.element(page.getByRole('button', { name: '1px', exact: true }))
				.toHaveAttribute('aria-pressed', 'true');
			expect(installation.drawings.get(drawing.id)).toEqual(drawing);
			expect(installation.templates[0].style).toEqual(style);
			await page.getByRole('button', { name: 'Apply template', exact: true }).click();
			await expect.poll(() => installation.drawings.get(drawing.id)?.style).toEqual(style);
		}
	);

	it('toggles Bollinger Bands independently of RSI and restores applied settings globally', async () => {
		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });
		const host = document.createElement('div');
		host.style.cssText = 'width:1000px;height:700px';
		document.body.appendChild(host);
		hosts.push(host);
		const props = {
			data: {
				pair: 'BTC/USD',
				timeframe: '1D' as const,
				candles: makeCandles(86400),
				drawings: [],
				stale: false,
				error: null,
				pairs: SAMPLE_PAIRS,
				pairsStale: false,
				priceDecimals: 1
			},
			params: {},
			form: undefined
		};
		const mounted = await render(Page, { target: host, props });
		await page.getByRole('button', { name: 'Indicators' }).click();
		const bands = page.getByRole('checkbox', { name: 'Bollinger Bands' });
		const rsi = page.getByRole('checkbox', { name: 'RSI', exact: true });
		await expect.element(bands).not.toBeChecked();
		await bands.click();
		await rsi.click();
		await expect.element(page.getByTestId('bollinger-readout')).toBeVisible();
		await expect.element(page.getByTestId('rsi-readout')).toBeVisible();
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('button', { name: 'Bollinger Bands settings' }).click();
		await page.getByRole('textbox', { name: 'Bollinger Bands length' }).fill('2');
		await page.getByRole('textbox', { name: 'Bollinger Bands multiplier' }).fill('1.5');
		const appliedReadout = page.getByTestId('bollinger-readout').element().textContent;
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(2, 1.5)');
		await page.getByRole('textbox', { name: 'Bollinger Bands length' }).fill('invalid draft');
		await expect
			.element(page.getByRole('textbox', { name: 'Bollinger Bands length' }))
			.toHaveFocus();
		await expect
			.element(page.getByRole('textbox', { name: 'Bollinger Bands length' }))
			.toHaveAttribute('aria-invalid', 'true');
		await page.getByRole('textbox', { name: 'Bollinger Bands multiplier' }).fill('1.25');
		await expect
			.element(page.getByRole('textbox', { name: 'Bollinger Bands multiplier' }))
			.toHaveAttribute('aria-invalid', 'true');
		await expect
			.element(page.getByText('Enter a number from 0.1 to 10 in increments of 0.1.'))
			.toBeVisible();
		expect(page.getByTestId('bollinger-readout').element().textContent).toBe(appliedReadout);
		await page.getByRole('button', { name: 'Close Bollinger Bands Settings' }).click();
		await expect
			.element(page.getByRole('button', { name: 'Bollinger Bands settings' }))
			.toHaveFocus();
		await page.getByRole('button', { name: 'Indicators' }).click();
		await rsi.click();
		await expect.element(bands).toBeChecked();
		await bands.click();
		expect(JSON.parse(localStorage.getItem('tradingeye:bollinger')!)).toEqual({
			enabled: false,
			length: 2,
			multiplier: 1.5
		});
		await bands.click();
		await mounted.unmount();
		await render(Page, {
			target: host,
			props: {
				...props,
				data: { ...props.data, pair: 'ETH/USD', timeframe: '1M', candles: makeCandles(2592000) }
			}
		});
		await page.getByRole('button', { name: 'Indicators' }).click();
		await expect.element(page.getByRole('checkbox', { name: 'Bollinger Bands' })).toBeChecked();
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(2, 1.5)');
	});

	it.each([
		['missing', null, false, 14],
		['malformed', '{broken', false, 14],
		['invalid', JSON.stringify({ enabled: 'yes', length: 501 }), false, 14],
		['valid', JSON.stringify({ enabled: true, length: 2 }), true, 2],
		[
			'thresholds',
			JSON.stringify({ enabled: true, length: 2, thresholds: { lower: 10.5, upper: 90 } }),
			true,
			2
		],
		[
			'unordered thresholds',
			JSON.stringify({ enabled: true, length: 2, thresholds: { lower: 90, upper: 10 } }),
			true,
			2
		],
		[
			'malformed thresholds',
			JSON.stringify({ enabled: true, length: 2, thresholds: { lower: '20', upper: null } }),
			true,
			2
		],
		[
			'appearance fields',
			JSON.stringify({
				enabled: true,
				length: 2,
				swingStrength: 0,
				maxPatternSpan: -1,
				divergenceEnabled: 'yes',
				failureSwingsEnabled: 'yes',
				appearance: {
					line: { color: '#ABCDEF', transparency: 101 },
					failureSwing: { color: 'bad', transparency: null },
					belowThreshold: { color: 'bad', transparency: 25 },
					aboveThreshold: { color: '#abcdef', transparency: 101 },
					shade: { color: 'bad', transparency: 50 },
					lowerGuide: null,
					centerGuide: { color: '#ff0000', transparency: 100 },
					upperGuide: { color: '#00ff00', transparency: 0 }
				}
			}),
			true,
			2
		],
		['independent fields', JSON.stringify({ enabled: true, length: 1.5 }), true, 14]
	] as const)(
		'restores safe global RSI settings from %s preferences',
		async (_, stored, enabled, length) => {
			if (stored === null) localStorage.removeItem(RSI_STORAGE_KEY);
			else localStorage.setItem(RSI_STORAGE_KEY, stored);
			const { webSocketFactory } = createFakeWsHarness();
			configureKrakenWsDefaults({ webSocketFactory });
			const host = document.createElement('div');
			document.body.appendChild(host);
			hosts.push(host);
			const mounted = await render(Page, {
				target: host,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles: makeCandles(86400),
						drawings: [],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});
			await page.getByRole('button', { name: 'Indicators' }).click();
			expect(host.querySelector('#rsi-length')).toBeNull();
			if (enabled) await expect.element(page.getByRole('checkbox', { name: 'RSI' })).toBeChecked();
			else await expect.element(page.getByRole('checkbox', { name: 'RSI' })).not.toBeChecked();
			if (enabled) {
				await page.getByRole('button', { name: 'RSI Settings', exact: true }).click();
				await expect
					.element(page.getByRole('textbox', { name: 'RSI length' }))
					.toHaveValue(String(length));
				await expect
					.element(page.getByRole('textbox', { name: 'Swing Strength', exact: true }))
					.toHaveValue('1');
				await expect
					.element(page.getByRole('textbox', { name: 'Maximum RSI Pattern Span', exact: true }))
					.toHaveValue('60');
				await expect
					.element(page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }))
					.toBeChecked();
				await expect
					.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
					.toBeChecked();
				await expect
					.element(page.getByRole('textbox', { name: 'Lower RSI threshold', exact: true }))
					.toHaveValue(_ === 'thresholds' ? '10.5' : '30');
				await expect
					.element(page.getByRole('textbox', { name: 'Upper RSI threshold', exact: true }))
					.toHaveValue(_ === 'thresholds' ? '90' : '70');
				await page.getByRole('tab', { name: 'Style', exact: true }).click();
				expect(
					host.querySelector<HTMLInputElement>('input[aria-label="RSI Failure Swings color"]')!
						.value
				).toBe('#2196ff');
				expect(
					host.querySelector<HTMLInputElement>(
						'input[aria-label="RSI Failure Swings transparency"]'
					)!.value
				).toBe('0');
				const color = host.querySelector<HTMLInputElement>(
					'input[aria-label="Normal RSI line color"]'
				)!;
				expect(color.value).toBe(_ === 'appearance fields' ? '#abcdef' : '#b39ddb');
				expect(
					host.querySelector<HTMLInputElement>('input[aria-label="Normal RSI line transparency"]')!
						.value
				).toBe('0');
				for (const label of ['Below-threshold RSI line', 'Above-threshold RSI line']) {
					expect(
						host.querySelector<HTMLInputElement>(`input[aria-label="${label} color"]`)!.value
					).toBe(_ === 'appearance fields' && label.startsWith('Above') ? '#abcdef' : '#00b0ff');
					expect(
						host.querySelector<HTMLInputElement>(`input[aria-label="${label} transparency"]`)!.value
					).toBe(_ === 'appearance fields' && label.startsWith('Below') ? '25' : '0');
				}
				if (_ === 'appearance fields') {
					expect(
						host.querySelector<HTMLInputElement>('input[aria-label="Shaded area color"]')!.value
					).toBe('#7e57c2');
					expect(
						host.querySelector<HTMLInputElement>('input[aria-label="Shaded area transparency"]')!
							.value
					).toBe('50');
					expect(
						host.querySelector<HTMLInputElement>('input[aria-label="Lower guide transparency"]')!
							.value
					).toBe('45');
					expect(
						host.querySelector<HTMLInputElement>('input[aria-label="Center guide transparency"]')!
							.value
					).toBe('100');
					expect(
						host.querySelector<HTMLInputElement>('input[aria-label="Upper guide transparency"]')!
							.value
					).toBe('0');
				}
				await page.getByRole('button', { name: 'Close RSI Settings' }).click();
				await expect
					.element(page.getByTestId('rsi-readout'))
					.toHaveTextContent(`RSI (${length}) 100.00`);
				await mounted.rerender({
					data: {
						pair: 'ETH/USD',
						timeframe: '1M',
						candles: [],
						drawings: [],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					}
				});
				await expect
					.element(page.getByTestId('rsi-readout'))
					.toHaveTextContent(`RSI (${length}) — Insufficient history`);
			}
		}
	);

	it('remembers applied RSI settings across toggles and a remount on another Pair and Timeframe', async () => {
		localStorage.removeItem(RSI_STORAGE_KEY);
		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });
		const host = document.createElement('div');
		document.body.appendChild(host);
		hosts.push(host);
		const props = {
			data: {
				pair: 'BTC/USD',
				timeframe: '1D' as const,
				candles: makeCandles(86400),
				drawings: [],
				stale: false,
				error: null,
				pairs: SAMPLE_PAIRS,
				pairsStale: false,
				priceDecimals: 1
			},
			params: {},
			form: undefined
		};
		const mounted = await render(Page, { target: host, props });
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'RSI' }).click();
		await page.getByRole('button', { name: 'RSI Settings', exact: true }).click();
		await page.getByRole('textbox', { name: 'RSI length' }).fill('2');
		const strength = page.getByRole('textbox', { name: 'Swing Strength', exact: true });
		const span = page.getByRole('textbox', { name: 'Maximum RSI Pattern Span', exact: true });
		await expect.element(strength).toHaveValue('1');
		await expect.element(span).toHaveValue('60');
		await expect
			.element(page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }))
			.toBeChecked();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
			.toBeChecked();
		await strength.fill('3');
		await span.fill('90');
		await page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }).click();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
			.toBeChecked();
		await page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }).click();
		for (const [control, invalidValues] of [
			[strength, ['', '0', '11', '1.5', 'NaN']],
			[span, ['', '0', '-1', '1.5', 'Infinity']]
		] as const) {
			const remembered = localStorage.getItem(RSI_STORAGE_KEY);
			for (const invalid of invalidValues) {
				await control.fill(invalid);
				await expect.element(control).toHaveAttribute('aria-invalid', 'true');
				expect(localStorage.getItem(RSI_STORAGE_KEY)).toBe(remembered);
			}
		}
		await strength.fill('3');
		await span.fill('90');
		const lower = page.getByRole('textbox', { name: 'Lower RSI threshold', exact: true });
		const upper = page.getByRole('textbox', { name: 'Upper RSI threshold', exact: true });
		await expect.element(lower).toHaveValue('30');
		await expect.element(upper).toHaveValue('70');
		await lower.fill('20.5');
		await upper.fill('100');
		const validThresholds = localStorage.getItem(RSI_STORAGE_KEY);
		for (const invalid of ['', '-1', '100', '101', 'NaN', 'Infinity']) {
			await lower.fill(invalid);
			await expect.element(lower).toHaveAttribute('aria-invalid', 'true');
			await expect
				.element(page.getByRole('alert'))
				.toHaveTextContent('Enter thresholds from 0 to 100 with lower strictly below upper.');
			expect(localStorage.getItem(RSI_STORAGE_KEY)).toBe(validThresholds);
		}
		await lower.fill('20.5');
		await upper.fill('20.5');
		await expect.element(upper).toHaveAttribute('aria-invalid', 'true');
		expect(localStorage.getItem(RSI_STORAGE_KEY)).toBe(validThresholds);
		await upper.fill('100');
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
			.not.toBeChecked();
		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		const slider = host.querySelector<HTMLInputElement>(
			'input[aria-label="Normal RSI line transparency"]'
		)!;
		slider.focus();
		await userEvent.keyboard('{End}');
		expect(slider.value).toBe('100');
		await userEvent.keyboard('{Home}');
		expect(slider.value).toBe('0');
		const styles = [
			['Normal RSI line', '#ff0000', '25'],
			['Below-threshold RSI line', '#aabbcc', '0'],
			['Above-threshold RSI line', '#123456', '100'],
			['Shaded area', '#00ff00', '80'],
			['Lower guide', '#0000ff', '10'],
			['Center guide', '#ffff00', '50'],
			['Upper guide', '#00ffff', '100'],
			['Regular RSI Divergence', '#ffaa00', '40'],
			['RSI Failure Swings', '#ff00aa', '25']
		] as const;
		for (const [label, color, transparency] of styles) {
			const colorInput = host.querySelector<HTMLInputElement>(
				`input[aria-label="${label} color"]`
			)!;
			colorInput.value = color;
			colorInput.dispatchEvent(new Event('input', { bubbles: true }));
			const transparencySlider = host.querySelector<HTMLInputElement>(
				`input[aria-label="${label} transparency"]`
			)!;
			transparencySlider.value = transparency;
			transparencySlider.dispatchEvent(new Event('input', { bubbles: true }));
		}
		const canvas = host.querySelector('canvas')!;
		const ctx = canvas.getContext('2d')!;
		const tracePixels = () => {
			const divider = host.querySelector<HTMLElement>('[role="separator"]')!;
			// Increasing Candle closes produce RSI 100. Sample its right-side trace,
			// away from the readout; inspect a small patch to tolerate subpixel placement.
			return Array.from(
				ctx.getImageData(
					canvas.width - Math.round(200 * devicePixelRatio),
					Math.floor((parseFloat(divider.style.top) + 4) * devicePixelRatio),
					4,
					4
				).data
			);
		};
		await expect
			.poll(() =>
				tracePixels().some((red, i, data) => i % 4 === 0 && red > 100 && red > data[i + 2] * 2)
			)
			.toBe(true);
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const remembered = localStorage.getItem(RSI_STORAGE_KEY);
		const savedPreferences: unknown = JSON.parse(remembered!);
		expect(savedPreferences).not.toHaveProperty('divergences');
		expect(savedPreferences).not.toHaveProperty('failureSwings');
		expect(savedPreferences).not.toHaveProperty('turningPoints');

		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) 100.00');
		await page.getByRole('tab', { name: 'Inputs', exact: true }).click();
		await page.getByRole('textbox', { name: 'RSI length' }).fill('invalid draft');
		await page.getByRole('button', { name: 'Close RSI Settings' }).click();
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'RSI' }).click();
		expect(host.querySelector('[data-testid="rsi-readout"]')).toBeNull();
		expect(JSON.parse(localStorage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
			enabled: false,
			length: 2
		});
		await page.getByRole('checkbox', { name: 'RSI' }).click();
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) 100.00');
		await mounted.unmount();
		await render(Page, {
			target: host,
			props: {
				...props,
				data: {
					...props.data,
					pair: 'ETH/USD',
					timeframe: '1M',
					candles: []
				}
			}
		});
		await expect
			.element(page.getByTestId('rsi-readout'))
			.toHaveTextContent('RSI (2) — Insufficient history');
		await page.getByRole('button', { name: 'Indicators' }).click();
		await expect.element(page.getByRole('checkbox', { name: 'RSI' })).toBeChecked();
		await page.getByRole('button', { name: 'RSI Settings', exact: true }).click();
		await expect.element(page.getByRole('textbox', { name: 'RSI length' })).toHaveValue('2');
		await expect
			.element(page.getByRole('textbox', { name: 'Swing Strength', exact: true }))
			.toHaveValue('3');
		await expect
			.element(page.getByRole('textbox', { name: 'Maximum RSI Pattern Span', exact: true }))
			.toHaveValue('90');
		await expect
			.element(page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }))
			.not.toBeChecked();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
			.not.toBeChecked();
		await expect.element(lower).toHaveValue('20.5');
		await expect.element(upper).toHaveValue('100');
		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		for (const [label, color, transparency] of styles) {
			expect(
				host.querySelector<HTMLInputElement>(`input[aria-label="${label} color"]`)!.value
			).toBe(color);
			expect(
				host.querySelector<HTMLInputElement>(`input[aria-label="${label} transparency"]`)!.value
			).toBe(transparency);
		}
		expect(JSON.parse(localStorage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
			thresholds: { lower: 20.5, upper: 100 },
			appearance: {
				line: { color: '#ff0000', transparency: 25 },
				belowThreshold: { color: '#aabbcc', transparency: 0 },
				aboveThreshold: { color: '#123456', transparency: 100 },
				shade: { color: '#00ff00', transparency: 80 },
				lowerGuide: { color: '#0000ff', transparency: 10 },
				centerGuide: { color: '#ffff00', transparency: 50 },
				upperGuide: { color: '#00ffff', transparency: 100 }
			}
		});
	}, 60000);

	it('applies valid RSI lengths and preserves the last applied setting for invalid edits', async () => {
		window.history.replaceState(window.history.state, '', '/');

		const requestedUrls: string[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			requestedUrls.push(urlStr);
			const parsed = new URL(urlStr, window.location.origin);
			const tf = (parsed.searchParams.get('tf') ?? '1D') as Timeframe;
			const step = tf === '1H' ? 3600 : tf === '4H' ? 14400 : tf === '1W' ? 604800 : 86400;

			return Promise.resolve(
				new Response(
					JSON.stringify({
						pair: 'BTC/USD',
						timeframe: tf,
						candles: makeCandles(step),
						stale: false
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400),
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		await expect
			.element(page.getByRole('button', { name: 'Indicators' }))
			.toHaveAttribute('aria-expanded', 'false');
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'RSI' }).click();
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (14) 100.00');
		await page.getByRole('button', { name: 'RSI Settings', exact: true }).click();
		const length = page.getByRole('textbox', { name: 'RSI length' });
		await expect.element(length).toHaveFocus();
		await length.fill('1');
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (1) 100.00');
		for (const invalid of ['', '1.5', 'abc', '0', '501']) {
			await length.fill(invalid);
			await expect
				.element(page.getByRole('alert'))
				.toHaveTextContent('Enter a whole number from 1 to 500.');
			await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (1) 100.00');
			expect(JSON.parse(localStorage.getItem(RSI_STORAGE_KEY)!)).toMatchObject({
				enabled: true,
				length: 1
			});
		}
		await length.fill('500');
		await expect
			.element(page.getByTestId('rsi-readout'))
			.toHaveTextContent('RSI (500) — Insufficient history');
		length.element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await expect
			.element(page.getByRole('dialog', { name: 'RSI Settings' }))
			.not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'RSI Settings', exact: true }))
			.toHaveFocus();
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'RSI' }).click();
		expect(host.querySelector('[data-testid="rsi-readout"]')).toBeNull();
	});

	it('keeps both Indicators’ applied settings across Pair and Timeframe changes when storage reads and writes fail', async () => {
		localStorage.setItem(RSI_STORAGE_KEY, '{"enabled":false,"length":28}');
		localStorage.setItem('tradingeye:bollinger', '{"enabled":false,"length":28,"multiplier":3}');
		const readRemembered = localStorage.getItem.bind(localStorage);
		vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('blocked read');
		});
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('blocked write');
		});
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const url = new URL(raw, window.location.origin);
			const pair = url.searchParams.get('pair') === 'ETH-USD' ? 'ETH/USD' : 'BTC/USD';
			const timeframe = (url.searchParams.get('tf') ?? '1D') as Timeframe;
			return Promise.resolve(
				new Response(
					JSON.stringify(
						url.pathname === '/api/drawings'
							? { pair, drawings: [] }
							: {
									pair,
									timeframe,
									candles: makeCandles(timeframe === '4H' ? 14400 : 86400),
									stale: false
								}
					)
				)
			);
		});
		configureKrakenWsDefaults({ webSocketFactory: createFakeWsHarness().webSocketFactory });
		const host = document.createElement('div');
		host.style.cssText = 'width:1000px;height:700px';
		document.body.appendChild(host);
		hosts.push(host);
		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400),
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});
		await page.getByRole('button', { name: 'Indicators' }).click();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI', exact: true }))
			.not.toBeChecked();
		await page.getByRole('checkbox', { name: 'RSI', exact: true }).click();
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (14) 100.00');
		await page.getByRole('button', { name: 'RSI Settings', exact: true }).click();
		await page.getByRole('textbox', { name: 'RSI length' }).fill('2');
		await page.getByRole('textbox', { name: 'Swing Strength', exact: true }).fill('4');
		await page.getByRole('textbox', { name: 'Maximum RSI Pattern Span', exact: true }).fill('120');
		await page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }).click();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
			.toBeChecked();
		await page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }).click();
		await page.getByRole('textbox', { name: 'Lower RSI threshold', exact: true }).fill('22.5');
		await page.getByRole('textbox', { name: 'Upper RSI threshold', exact: true }).fill('85');
		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		const setSlider = (label: string, val: string) => {
			const el = host.querySelector<HTMLInputElement>(`input[aria-label="${label} transparency"]`)!;
			el.value = val;
			el.dispatchEvent(new Event('input', { bubbles: true }));
		};
		setSlider('RSI Failure Swings', '65');
		setSlider('Regular RSI Divergence', '35');
		setSlider('Below-threshold RSI line', '35');
		setSlider('Above-threshold RSI line', '100');
		setSlider('Shaded area', '13');
		await page.getByRole('button', { name: 'Close RSI Settings' }).click();
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'Bollinger Bands' }).click();
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('button', { name: 'Bollinger Bands settings' }).click();
		await page.getByRole('textbox', { name: 'Bollinger Bands length' }).fill('2');
		await page.getByRole('textbox', { name: 'Bollinger Bands multiplier' }).fill('1.5');
		await page.getByRole('button', { name: 'Close Bollinger Bands Settings' }).click();
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(2, 1.5)');
		await page.getByTestId('timeframe-btn-4H').click();
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-timeframe'))
			.toBe('4H');
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) 100.00');
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(2, 1.5)');
		await userEvent.keyboard('/');
		await page.getByTestId('pair-search-input').fill('ETH');
		await userEvent.keyboard('{Enter}');
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-pair'))
			.toBe('ETH/USD');
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) 100.00');
		await page.getByRole('button', { name: 'Indicators' }).click();
		await expect.element(page.getByRole('checkbox', { name: 'RSI', exact: true })).toBeChecked();
		await expect.element(page.getByRole('checkbox', { name: 'Bollinger Bands' })).toBeChecked();
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(2, 1.5)');
		await page.getByRole('button', { name: 'RSI Settings', exact: true }).click();
		await expect
			.element(page.getByRole('textbox', { name: 'Swing Strength', exact: true }))
			.toHaveValue('4');
		await expect
			.element(page.getByRole('textbox', { name: 'Maximum RSI Pattern Span', exact: true }))
			.toHaveValue('120');
		await expect
			.element(page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }))
			.not.toBeChecked();
		await expect
			.element(page.getByRole('checkbox', { name: 'RSI Failure Swings', exact: true }))
			.not.toBeChecked();
		await expect
			.element(page.getByRole('textbox', { name: 'Lower RSI threshold', exact: true }))
			.toHaveValue('22.5');
		await expect
			.element(page.getByRole('textbox', { name: 'Upper RSI threshold', exact: true }))
			.toHaveValue('85');
		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		expect(
			host.querySelector<HTMLInputElement>('input[aria-label="Shaded area transparency"]')!.value
		).toBe('13');
		expect(
			host.querySelector<HTMLInputElement>('input[aria-label="RSI Failure Swings transparency"]')!
				.value
		).toBe('65');
		expect(
			host.querySelector<HTMLInputElement>(
				'input[aria-label="Regular RSI Divergence transparency"]'
			)!.value
		).toBe('35');
		expect(
			host.querySelector<HTMLInputElement>(
				'input[aria-label="Below-threshold RSI line transparency"]'
			)!.value
		).toBe('35');
		expect(
			host.querySelector<HTMLInputElement>(
				'input[aria-label="Above-threshold RSI line transparency"]'
			)!.value
		).toBe('100');
		await userEvent.keyboard('{Escape}');
		await expect
			.element(page.getByRole('button', { name: 'RSI Settings', exact: true }))
			.toHaveFocus();
		expect(readRemembered('tradingeye:bollinger')).toBe(
			'{"enabled":false,"length":28,"multiplier":3}'
		);
		expect(readRemembered(RSI_STORAGE_KEY)).toBe('{"enabled":false,"length":28}');
	});

	it('syncs canonical pair & tf to URL on mount and switches Timeframes via toolbar click and keyboard 1-5', async () => {
		window.history.replaceState(window.history.state, '', '/');

		const requestedUrls: string[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			requestedUrls.push(urlStr);
			const parsed = new URL(urlStr, window.location.origin);
			const tf = (parsed.searchParams.get('tf') ?? '1D') as Timeframe;
			const step = tf === '1H' ? 3600 : tf === '4H' ? 14400 : tf === '1W' ? 604800 : 86400;

			return Promise.resolve(
				new Response(
					JSON.stringify({
						pair: 'BTC/USD',
						timeframe: tf,
						candles: makeCandles(step),
						stale: false
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400),
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		// URL synced on mount
		await expect
			.poll(() => new URLSearchParams(window.location.search).get('pair'))
			.toBe('BTC-USD');
		expect(new URLSearchParams(window.location.search).get('tf')).toBe('1D');

		// Click 4H button
		await page.getByTestId('timeframe-btn-4H').click();
		await expect
			.poll(() => host.querySelector('[data-timeframe]')?.getAttribute('data-timeframe'))
			.toBe('4H');
		await expect
			.element(page.getByTestId('timeframe-btn-4H'))
			.toHaveAttribute('aria-pressed', 'true');
		expect(new URLSearchParams(window.location.search).get('tf')).toBe('4H');
		expect(new URLSearchParams(window.location.search).get('pair')).toBe('BTC-USD');
		expect(requestedUrls[0]).toContain('/api/candles?pair=BTC-USD&tf=4H');

		// Press '5' to switch to 1M
		await userEvent.keyboard('5');
		await expect
			.poll(() => host.querySelector('[data-timeframe]')?.getAttribute('data-timeframe'))
			.toBe('1M');
		await expect
			.element(page.getByTestId('timeframe-btn-1M'))
			.toHaveAttribute('aria-pressed', 'true');
		expect(new URLSearchParams(window.location.search).get('tf')).toBe('1M');
		expect(new URLSearchParams(window.location.search).get('pair')).toBe('BTC-USD');
		expect(requestedUrls[1]).toContain('/api/candles?pair=BTC-USD&tf=1M');
	});

	it('searches a Pair, selects via keyboard, reloads Candles with priceDecimals, and keeps pair & tf URL params in sync', async () => {
		for (const dock of document.querySelectorAll('devframes-dock-embedded')) {
			dock.remove();
		}

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		const candlesPayload: CandlesResponse = {
			pair: 'DOGE/USD',
			timeframe: '1D',
			candles: DOGE_CANDLES,
			stale: false
		};

		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const parsed = new URL(urlStr, window.location.origin);
			if (parsed.pathname === '/api/drawings') {
				return Promise.resolve(
					new Response(JSON.stringify({ pair: 'DOGE/USD', drawings: [] }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					})
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify(candlesPayload), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			);
		});

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: INITIAL_CANDLES,
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		await expect.element(page.getByTestId('active-pair')).toHaveTextContent('BTC/USD');

		// Open switcher via '/' keyboard shortcut
		await userEvent.keyboard('/');
		const searchInput = page.getByTestId('pair-search-input');
		await expect.element(searchInput).toBeVisible();

		// Search for DOGE and select via Enter
		await userEvent.fill(searchInput, 'doge');
		await userEvent.keyboard('{Enter}');

		await expect.element(page.getByTestId('active-pair')).toHaveTextContent('DOGE/USD');

		const requestedUrls = fetchSpy.mock.calls.map(([arg]) => {
			const raw = typeof arg === 'string' ? arg : arg instanceof URL ? arg.toString() : arg.url;
			return new URL(raw, window.location.origin);
		});
		const candlesUrl = requestedUrls.find((u) => u.pathname === '/api/candles');
		expect(candlesUrl).toBeDefined();
		expect(candlesUrl!.searchParams.get('pair')).toBe('DOGE-USD');
		expect(candlesUrl!.searchParams.get('tf')).toBe('1D');

		// Verify chart container received updated pair and priceDecimals
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-pair'))
			.toBe('DOGE/USD');
		expect(host.querySelector('.chart-container')?.getAttribute('data-price-decimals')).toBe('5');

		// Verify URL query string updated to pair=DOGE-USD while preserving tf=1D
		const currentUrl = new URL(window.location.href);
		expect(currentUrl.searchParams.get('pair')).toBe('DOGE-USD');
		expect(currentUrl.searchParams.get('tf')).toBe('1D');
	});

	it('keeps failure swings, divergence and highlights together through live closure, navigation and Pair/Timeframe changes', async () => {
		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');
		localStorage.setItem(
			RSI_STORAGE_KEY,
			JSON.stringify({
				enabled: true,
				length: 2,
				appearance: {
					divergence: { color: '#ff0000', transparency: 0 },
					failureSwing: { color: '#00ff00', transparency: 0 }
				}
			})
		);
		const fixture = (step: number, mirror = false): Candle[] =>
			[100, 102, 100, 98, 99, 98.625, 98.8125, 99.0625, 99].map((close, i) => {
				const low = i === 3 ? 90 : i === 5 ? 80 : close - 1;
				return {
					openTime: 1704067200 + i * step,
					open: mirror ? 300 - close : close,
					close: mirror ? 300 - close : close,
					high: mirror ? 300 - low : close + 1,
					low: mirror ? 299 - close : low,
					volume: 100,
					isClosed: i < 8
				};
			});
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const url = new URL(
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
				location.origin
			);
			const pair = (url.searchParams.get('pair') ?? 'BTC/USD').replace('-', '/');
			const timeframe = url.searchParams.get('tf') ?? '1D';
			return Promise.resolve(
				new Response(
					JSON.stringify(
						url.pathname === '/api/drawings'
							? { drawings: [] }
							: {
									pair,
									timeframe,
									candles: fixture(timeframe === '4H' ? 14400 : 86400, pair === 'ETH/USD'),
									stale: false
								}
					),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		});
		const { sockets, webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });
		const host = document.createElement('div');
		host.style.cssText = 'width:1000px;height:700px';
		document.body.appendChild(host);
		hosts.push(host);
		const initial = fixture(86400)
			.slice(0, 8)
			.map((c, i) => ({ ...c, isClosed: i < 7 }));
		const props = {
			data: {
				pair: 'BTC/USD',
				timeframe: '1D' as const,
				candles: initial,
				drawings: [],
				stale: false,
				error: null,
				pairs: SAMPLE_PAIRS,
				pairsStale: false,
				priceDecimals: 2
			},
			params: {},
			form: undefined
		};
		const mounted = await render(Page, { target: host, props });
		const colors = () => {
			const canvas = host.querySelector('canvas')!;
			const divider = host.querySelector<HTMLElement>('[role="separator"]')!;
			const top = Math.round((parseFloat(divider.style.top) + 4) * devicePixelRatio);
			const data = canvas
				.getContext('2d')!
				.getImageData(
					0,
					top,
					canvas.width - 80 * devicePixelRatio,
					canvas.height - top - 28 * devicePixelRatio
				).data;
			let divergence = 0,
				failure = 0,
				highlight = 0;
			for (let i = 0; i < data.length; i += 4) {
				if (data[i] > 200 && data[i + 1] < 80 && data[i + 2] < 80) divergence++;
				if (data[i] < 60 && data[i + 1] > 180 && data[i + 2] < 60) failure++;
				if (data[i] < 60 && data[i + 1] > 100 && data[i + 2] > 200) highlight++;
			}
			return { divergence: divergence > 0, failure: failure > 0, highlight: highlight > 0 };
		};
		await expect.poll(colors).toEqual({ divergence: true, failure: false, highlight: true });
		sockets[0].open();
		const tick = (index: number, close: number) =>
			sockets[0].pushMessage({
				channel: 'ohlc',
				type: 'update',
				data: [
					{
						symbol: 'BTC/USD',
						interval: 1440,
						interval_begin: new Date((1704067200 + index * 86400) * 1000).toISOString(),
						open: close,
						close,
						high: close + 1,
						low: close - 1,
						volume: 100
					}
				]
			});
		// Provisional replacement still cannot complete the pattern.
		tick(7, 100);
		await expect.element(page.getByTestId('rsi-readout')).toHaveTextContent('RSI (2) 83.93');
		expect(colors().failure).toBe(false);
		tick(7, 99.0625);
		tick(8, 99);
		await expect.poll(colors).toEqual({ divergence: true, failure: true, highlight: true });
		const preferences = localStorage.getItem(RSI_STORAGE_KEY);
		for (let update = 0; update < 3; update++) tick(8, 99);
		const canvas = host.querySelector('canvas')!;
		const bounds = canvas.getBoundingClientRect();
		canvas.dispatchEvent(
			new WheelEvent('wheel', {
				clientX: bounds.left + bounds.width * 0.6,
				clientY: bounds.top + 200,
				deltaY: -120,
				bubbles: true,
				cancelable: true
			})
		);
		host
			.querySelector('[role="separator"]')!
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		await expect.poll(colors).toEqual({ divergence: true, failure: true, highlight: true });
		await page.getByTestId('timeframe-btn-4H').click();
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-timeframe'))
			.toBe('4H');
		await expect.poll(colors).toEqual({ divergence: true, failure: true, highlight: true });
		await userEvent.keyboard('/');
		await page.getByTestId('pair-search-input').fill('ETH');
		await userEvent.keyboard('{Enter}');
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-pair'))
			.toBe('ETH/USD');
		await expect.poll(colors).toEqual({ divergence: true, failure: true, highlight: true });
		expect(localStorage.getItem(RSI_STORAGE_KEY)).toBe(preferences);
		expect(host.querySelector('.chart-container')?.getAttribute('data-drawing-count')).toBe('0');
		await mounted.unmount();
		await render(Page, {
			target: host,
			props: {
				...props,
				data: { ...props.data, pair: 'ETH/USD', timeframe: '4H', candles: fixture(14400, true) }
			}
		});
		await expect.poll(colors).toEqual({ divergence: true, failure: true, highlight: true });
	}, 30000);

	it('updates Forming Candle live, rolls 1D ticks into 1M, and transitions header status across live/reconnecting/stale', async () => {
		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		const jan1 = Date.UTC(2024, 0, 1) / 1000;
		const jan15 = Date.UTC(2024, 0, 15) / 1000;
		const monthlyCandles: Candle[] = [
			{
				openTime: jan1,
				open: 42000,
				high: 45000,
				low: 41000,
				close: 43000,
				volume: 1000,
				isClosed: false
			}
		];

		vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					pair: 'BTC/USD',
					timeframe: '1M',
					candles: monthlyCandles,
					stale: false
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { sockets, webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory, initialBackoffMs: 25 });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: [
						{
							openTime: jan15,
							open: 42000,
							high: 42500,
							low: 41800,
							close: 42300,
							volume: 100,
							isClosed: false
						}
					],
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		// Before WS opens while REST data is fresh, header reflects reconnecting
		const statusBadge = page.getByTestId('connection-status');
		await expect.element(statusBadge).toHaveAttribute('data-status', 'reconnecting');

		// WS opens -> header transitions to live and subscribes to BTC/USD 1440
		expect(sockets).toHaveLength(1);
		sockets[0].open();
		await expect.element(statusBadge).toHaveAttribute('data-status', 'live');
		expect(JSON.parse(sockets[0].sent[0])).toEqual({
			method: 'subscribe',
			params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 1440, snapshot: true }
		});

		// Push live tick for active 1D Forming Candle -> updates data-last-price and OHLCV legend
		sockets[0].pushMessage({
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 1440,
					interval_begin: '2024-01-15T00:00:00.000000000Z',
					open: 42000,
					high: 43250.5,
					low: 41800,
					close: 43120.5,
					volume: 145
				}
			]
		});
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-last-price'))
			.toBe('43,120.5');

		// Switch to 1M -> stays subscribed to interval 1440 and rolls incoming 1D tick into Jan 1M candle
		await page.getByTestId('timeframe-btn-1M').click();
		await expect
			.poll(() => host.querySelector('[data-timeframe]')?.getAttribute('data-timeframe'))
			.toBe('1M');

		sockets[0].pushMessage({
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'BTC/USD',
					interval: 1440,
					interval_begin: '2024-01-15T00:00:00.000000000Z',
					open: 43000,
					high: 46200,
					low: 42900,
					close: 46100.5,
					volume: 80
				}
			]
		});
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-last-price'))
			.toBe('46,100.5');

		// Simulate WS disconnect -> header transitions to reconnecting, then reconnects and recovers to live
		sockets[0].drop();
		await expect.element(statusBadge).toHaveAttribute('data-status', 'reconnecting');

		await expect.poll(() => sockets.length).toBeGreaterThanOrEqual(2);
		sockets[1].open();
		await expect.element(statusBadge).toHaveAttribute('data-status', 'live');
	});

	it('keeps header status badge as stale when REST data is stale even after WebSocket connects', async () => {
		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { sockets, webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: INITIAL_CANDLES,
					drawings: [],
					stale: true,
					error: 'Serving cached REST data',
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		const statusBadge = page.getByTestId('connection-status');
		await expect.element(statusBadge).toHaveAttribute('data-status', 'stale');

		// Even when WebSocket opens, stale REST state must not be masked as live
		expect(sockets).toHaveLength(1);
		sockets[0].open();
		await expect.element(statusBadge).toHaveAttribute('data-status', 'stale');
	});

	it('delays loadedPair & WS subscription until /api/candles resolves so pair switches do not mix ticks or corrupt viewport', async () => {
		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		let resolveFetch!: (response: Response) => void;
		const deferredFetch = new Promise<Response>((resolve) => {
			resolveFetch = resolve;
		});

		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const parsed = new URL(urlStr, window.location.origin);
			if (parsed.pathname === '/api/drawings') {
				return Promise.resolve(
					new Response(JSON.stringify({ pair: 'DOGE/USD', drawings: [] }), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					})
				);
			}
			return deferredFetch;
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { sockets, webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: INITIAL_CANDLES,
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		expect(sockets).toHaveLength(1);
		sockets[0].open();
		expect(JSON.parse(sockets[0].sent[0])).toEqual({
			method: 'subscribe',
			params: { channel: 'ohlc', symbol: ['BTC/USD'], interval: 1440, snapshot: true }
		});

		// Initiate switch to DOGE/USD while /api/candles is still in flight
		await userEvent.keyboard('/');
		const searchInput = page.getByTestId('pair-search-input');
		await expect.element(searchInput).toBeVisible();
		await userEvent.fill(searchInput, 'doge');
		await userEvent.keyboard('{Enter}');

		// Header shows DOGE/USD; the chart waits while WS remains on loaded BTC/USD.
		await expect.element(page.getByTestId('active-pair')).toHaveTextContent('DOGE/USD');
		expect(host.querySelector('.chart-container')).toBeNull();
		expect(sockets[0].sent).toHaveLength(1);

		// A DOGE/USD live tick arriving before /api/candles resolves must NOT merge into BTC/USD candles
		sockets[0].pushMessage({
			channel: 'ohlc',
			type: 'update',
			data: [
				{
					symbol: 'DOGE/USD',
					interval: 1440,
					interval_begin: '2024-01-01T00:00:00.000000000Z',
					open: 0.14123,
					high: 0.15,
					low: 0.13,
					close: 0.14999,
					volume: 500000
				}
			]
		});
		expect(host.querySelector('.chart-container')).toBeNull();

		// Now resolve /api/candles for DOGE/USD -> chart switches pair cleanly and WS subscribes to DOGE/USD
		resolveFetch(
			new Response(
				JSON.stringify({
					pair: 'DOGE/USD',
					timeframe: '1D',
					candles: DOGE_CANDLES,
					stale: false
				} satisfies CandlesResponse),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-pair'))
			.toBe('DOGE/USD');
		expect(host.querySelector('.chart-container')?.getAttribute('data-last-price')).toBe('0.14652');
		expect(host.querySelector('.chart-container')?.getAttribute('data-price-decimals')).toBe('5');

		const subscribedSymbols = sockets[0].sent
			.map((raw) => JSON.parse(raw) as { method: string; params?: { symbol?: string[] } })
			.filter((msg) => msg.method === 'subscribe')
			.flatMap((msg) => msg.params?.symbol ?? []);
		expect(subscribedSymbols).toEqual(['BTC/USD', 'DOGE/USD']);
	});

	it('activates Rectangle tool via Drawing Toolbar or Alt+R (suppressed in inputs), creates & persists via POST /api/drawings, and returns to Pointer', async () => {
		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		const postBodies: Array<Record<string, unknown>> = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const parsed = new URL(urlStr, window.location.origin);
			if (parsed.pathname === '/api/drawings' && init?.method === 'POST') {
				const rawBody = typeof init.body === 'string' ? init.body : '{}';
				const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
				postBodies.push(parsedBody);
				return Promise.resolve(
					new Response(
						JSON.stringify({
							id: 'rect-created-1',
							...parsedBody,
							createdAt: 1704067200000,
							updatedAt: 1704067200000
						}),
						{ status: 201, headers: { 'content-type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400, 30),
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		const pointerBtn = page.getByTestId('tool-pointer');
		const rectBtn = page.getByTestId('tool-rectangle');
		await expect.element(pointerBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(rectBtn).toHaveAttribute('aria-pressed', 'false');

		// Alt+R suppressed when Pair search input is focused
		await userEvent.keyboard('/');
		const searchInput = page.getByTestId('pair-search-input');
		await expect.element(searchInput).toBeVisible();
		searchInput
			.element()
			.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true })
			);
		await expect.element(rectBtn).toHaveAttribute('aria-pressed', 'false');

		// Close search input and press Alt+R globally -> activates Rectangle tool
		await userEvent.keyboard('{Escape}');
		window.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true })
		);
		await expect.element(rectBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(pointerBtn).toHaveAttribute('aria-pressed', 'false');

		// Click-click on canvas to create a Rectangle
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 10,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 120,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 10,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 120,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 10,
				clientX: rect.left + 380,
				clientY: rect.top + 260,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 11,
				button: 0,
				clientX: rect.left + 380,
				clientY: rect.top + 260,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 11,
				button: 0,
				clientX: rect.left + 380,
				clientY: rect.top + 260,
				bubbles: true
			})
		);

		// Auto-returns to Pointer tool and persists via POST /api/drawings
		await expect.element(pointerBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(rectBtn).toHaveAttribute('aria-pressed', 'false');
		await expect.poll(() => postBodies.length).toBe(1);
		expect(postBodies[0].pair).toBe('BTC/USD');
		expect(postBodies[0].type).toBe('rectangle');
		expect(Array.isArray(postBodies[0].points)).toBe(true);
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
			.toBe('1');
	});

	it('activates Fibonacci Retracement tool via Drawing Toolbar or Alt+F (suppressed in inputs), creates & persists via POST /api/drawings, and returns to Pointer', async () => {
		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		const postBodies: Array<Record<string, unknown>> = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const parsed = new URL(urlStr, window.location.origin);
			if (parsed.pathname === '/api/drawings' && init?.method === 'POST') {
				const rawBody = typeof init.body === 'string' ? init.body : '{}';
				const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
				postBodies.push(parsedBody);
				return Promise.resolve(
					new Response(
						JSON.stringify({
							id: 'fib-created-1',
							...parsedBody,
							createdAt: 1704067200000,
							updatedAt: 1704067200000
						}),
						{ status: 201, headers: { 'content-type': 'application/json' } }
					)
				);
			}
			return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		const mounted = await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400, 30),
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		const labels = vi.spyOn(CanvasRenderingContext2D.prototype, 'fillText');
		const pointerBtn = page.getByTestId('tool-pointer');
		const fibBtn = page.getByTestId('tool-fibonacci-retracement');
		await expect.element(pointerBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(fibBtn).toHaveAttribute('aria-pressed', 'false');

		// Alt+F suppressed when Pair search input is focused
		await userEvent.keyboard('/');
		const searchInput = page.getByTestId('pair-search-input');
		await expect.element(searchInput).toBeVisible();
		searchInput
			.element()
			.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', altKey: true, bubbles: true })
			);
		await expect.element(fibBtn).toHaveAttribute('aria-pressed', 'false');

		// Close search input and press Alt+F globally -> activates Fibonacci Retracement tool
		await userEvent.keyboard('{Escape}');
		window.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', altKey: true, bubbles: true })
		);
		await expect.element(fibBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(pointerBtn).toHaveAttribute('aria-pressed', 'false');

		// Click-click on canvas to create a Fibonacci Retracement
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 10,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 120,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 10,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 120,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 10,
				clientX: rect.left + 380,
				clientY: rect.top + 260,
				bubbles: true
			})
		);
		await expect
			.poll(() => labels.mock.calls.some(([text]) => text.startsWith('0.618 (')))
			.toBe(true);
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await expect.element(fibBtn).toHaveAttribute('aria-pressed', 'true');
		expect(postBodies).toHaveLength(0);
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 12,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 120,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 12,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 120,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 11,
				button: 0,
				clientX: rect.left + 380,
				clientY: rect.top + 260,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 11,
				button: 0,
				clientX: rect.left + 380,
				clientY: rect.top + 260,
				bubbles: true
			})
		);

		// Auto-returns to Pointer tool and persists via POST /api/drawings
		await expect.element(pointerBtn).toHaveAttribute('aria-pressed', 'true');
		await expect.element(fibBtn).toHaveAttribute('aria-pressed', 'false');
		await expect.poll(() => postBodies.length).toBe(1);
		expect(postBodies[0].pair).toBe('BTC/USD');
		expect(postBodies[0].type).toBe('fibonacci_retracement');
		expect(Array.isArray(postBodies[0].points)).toBe(true);
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
			.toBe('1');
		await mounted.unmount();
		labels.mockClear();
		const persisted = JSON.parse(
			JSON.stringify({
				id: 'fib-created-1',
				...postBodies[0],
				createdAt: 1704067200000,
				updatedAt: 1704067200000
			})
		) as Drawing;
		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400, 30),
					drawings: [persisted],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
			.toBe('1');
		await expect
			.poll(() => labels.mock.calls.some(([text]) => text.startsWith('0.618 (')))
			.toBe(true);
		expect(postBodies).toHaveLength(1);

		const modal = document.createElement('div');
		modal.setAttribute('role', 'dialog');
		modal.setAttribute('data-suppress-chart-shortcuts', 'true');
		host.appendChild(modal);
		window.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', altKey: true, bubbles: true })
		);
		await expect
			.element(page.getByTestId('tool-fibonacci-retracement'))
			.toHaveAttribute('aria-pressed', 'false');
		modal.remove();
		// Toolbar activation also works directly after hydration.
		await page.getByTestId('tool-fibonacci-retracement').click();
		await expect
			.element(page.getByTestId('tool-fibonacci-retracement'))
			.toHaveAttribute('aria-pressed', 'true');
	});

	it('hydrates Pair Drawings on load, keeps them across Timeframes, and isolates them on Pair switch', async () => {
		window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');

		const btcRect: RectangleDrawing = {
			id: 'btc-rect-1',
			pair: 'BTC/USD',
			type: 'rectangle',
			points: [
				{ time: 1704067200, price: 42000 },
				{ time: 1704240000, price: 43000 }
			],
			style: {
				borderColor: '#2962ff',
				borderOpacity: 1,
				borderWidth: 1,
				fillColor: '#2962ff',
				fillOpacity: 0.2
			},
			createdAt: 1,
			updatedAt: 1
		};
		const dogeRects: Drawing[] = [
			{
				id: 'doge-rect-1',
				pair: 'DOGE/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 0.14 },
					{ time: 1704240000, price: 0.15 }
				],
				style: {
					borderColor: '#ff9800',
					borderOpacity: 1,
					borderWidth: 2,
					fillColor: '#ff9800',
					fillOpacity: 0.25
				},
				createdAt: 2,
				updatedAt: 2
			},
			{
				id: 'doge-rect-2',
				pair: 'DOGE/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 0.135 },
					{ time: 1704153600, price: 0.142 }
				],
				style: {
					borderColor: '#26a69a',
					borderOpacity: 1,
					borderWidth: 1,
					fillColor: '#26a69a',
					fillOpacity: 0.2
				},
				createdAt: 3,
				updatedAt: 3
			}
		];

		const drawingsFetches: string[] = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const parsed = new URL(urlStr, window.location.origin);
			if (parsed.pathname === '/api/drawings') {
				drawingsFetches.push(urlStr);
				const payload: DrawingsResponse = { pair: 'DOGE/USD', drawings: dogeRects };
				return Promise.resolve(
					new Response(JSON.stringify(payload), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					})
				);
			}
			const pairParam = parsed.searchParams.get('pair');
			const tf = (parsed.searchParams.get('tf') ?? '1D') as Timeframe;
			const isDoge = pairParam === 'DOGE-USD';
			return Promise.resolve(
				new Response(
					JSON.stringify({
						pair: isDoge ? 'DOGE/USD' : 'BTC/USD',
						timeframe: tf,
						candles: isDoge ? DOGE_CANDLES : makeCandles(14400, 30),
						stale: false
					} satisfies CandlesResponse),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400, 30),
					drawings: [btcRect],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		// Hydrated BTC/USD drawing immediately available
		expect(host.querySelector('.chart-container')?.getAttribute('data-drawing-count')).toBe('1');

		// Switch Timeframe 1D -> 4H: keeps BTC/USD drawing without re-fetching /api/drawings
		await page.getByTestId('timeframe-btn-4H').click();
		await expect
			.poll(() => host.querySelector('[data-timeframe]')?.getAttribute('data-timeframe'))
			.toBe('4H');
		expect(drawingsFetches).toHaveLength(0);
		expect(host.querySelector('.chart-container')?.getAttribute('data-drawing-count')).toBe('1');

		// Switch Pair BTC/USD -> DOGE/USD: fetches DOGE/USD drawings and isolates them
		await userEvent.keyboard('/');
		const searchInput = page.getByTestId('pair-search-input');
		await userEvent.fill(searchInput, 'doge');
		await userEvent.keyboard('{Enter}');

		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-pair'))
			.toBe('DOGE/USD');
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
			.toBe('2');
		expect(drawingsFetches).toHaveLength(1);
		expect(drawingsFetches[0]).toContain('/api/drawings?pair=DOGE-USD');
	});

	it.each(['candles', 'drawings'] as const)(
		'waits for independently delayed %s before displaying and editing the destination Pair',
		async (delayed) => {
			window.history.replaceState(null, '', '/?pair=BTC-USD&tf=1D');
			const { webSocketFactory } = createFakeWsHarness();
			configureKrakenWsDefaults({ webSocketFactory });
			let release!: () => void;
			const gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			const completed: string[] = [];
			vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
				const url = new URL(
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
					window.location.origin
				);
				if (url.pathname === '/api/pairs')
					return Response.json({ pairs: SAMPLE_PAIRS, stale: false });
				const resource = url.pathname.endsWith('drawings') ? 'drawings' : 'candles';
				if (resource === delayed) await gate;
				completed.push(resource);
				return Response.json(
					resource === 'drawings'
						? { pair: 'DOGE/USD', drawings: [] }
						: { pair: 'DOGE/USD', timeframe: '1D', candles: DOGE_CANDLES, stale: false }
				);
			});
			const host = document.createElement('div');
			host.style.width = '1000px';
			host.style.height = '600px';
			document.body.appendChild(host);
			hosts.push(host);
			await render(Page, {
				target: host,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles: makeCandles(86400),
						drawings: [],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});
			expect(host.querySelector('.chart-container')?.getAttribute('data-pair')).toBe('BTC/USD');
			await userEvent.keyboard('/');
			await userEvent.fill(page.getByTestId('pair-search-input'), 'doge');
			await userEvent.keyboard('{Enter}');
			await expect.poll(() => completed.length).toBe(1);
			// No pointer surface may combine destination Drawings with previous Candles.
			expect(host.querySelector('.chart-container')).toBeNull();
			release();
			await expect
				.poll(() => host.querySelector('.chart-container')?.getAttribute('data-pair'))
				.toBe('DOGE/USD');
		}
	);

	it('persists Rectangle move via PATCH /api/drawings/:id and deletion via Delete/Backspace to DELETE /api/drawings/:id', async () => {
		const candles = makeCandles(86400, 40);
		const rectId = 'rect-manip-1';
		const initialRect: Drawing = {
			id: rectId,
			pair: 'BTC/USD',
			type: 'rectangle',
			points: [
				{ time: candles[20].openTime, price: candles[39].high + 200 },
				{ time: candles[30].openTime, price: candles[39].low - 200 }
			],
			style: {
				borderColor: '#2962ff',
				borderOpacity: 1,
				borderWidth: 2,
				fillColor: '#2962ff',
				fillOpacity: 0.2
			},
			createdAt: 1000,
			updatedAt: 1000
		};

		const patchCalls: Array<{
			url: string;
			body: { points?: Array<{ time: number; price: number }> };
		}> = [];
		const deleteCalls: string[] = [];

		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			const method = init?.method ?? 'GET';

			if (urlStr.includes(`/api/drawings/${rectId}`) && method === 'PATCH') {
				const rawBody = typeof init?.body === 'string' ? init.body : '{}';
				const body = JSON.parse(rawBody) as {
					points?: Array<{ time: number; price: number }>;
				};
				patchCalls.push({ url: urlStr, body });
				return Promise.resolve(
					new Response(
						JSON.stringify({
							...initialRect,
							points: body.points ?? initialRect.points,
							updatedAt: 2000
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					)
				);
			}

			if (urlStr.includes(`/api/drawings/${rectId}`) && method === 'DELETE') {
				deleteCalls.push(urlStr);
				return Promise.resolve(new Response(null, { status: 204 }));
			}

			return Promise.resolve(
				new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 })
			);
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles,
					drawings: [initialRect],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});

		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

		const canvas = host.querySelector('[data-testid="candlestick-canvas"]') as HTMLCanvasElement;
		const rect = canvas.getBoundingClientRect();

		// Compute the left border X of initialRect: default candleStep=10, rightIndex=(39+8)=47, plotWidth=rect.width-76
		const plotWidth = rect.width - 76;
		const leftBorderX = plotWidth - (47 - 20 + 0.5) * 10;
		const midY = (rect.height - 28) / 2;

		// Click & drag left border right by 30px (3 candle slots) to select and move
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 50,
				button: 0,
				clientX: rect.left + leftBorderX,
				clientY: rect.top + midY,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 50,
				clientX: rect.left + leftBorderX + 30,
				clientY: rect.top + midY,
				bubbles: true
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 50,
				clientX: rect.left + leftBorderX + 30,
				clientY: rect.top + midY,
				bubbles: true
			})
		);

		await expect.poll(() => patchCalls.length).toBe(1);
		expect(patchCalls[0].url).toContain(`/api/drawings/${rectId}`);
		expect(patchCalls[0].body.points).toHaveLength(2);
		expect(patchCalls[0].body.points![0].time).toBe(candles[23].openTime);
		expect(patchCalls[0].body.points![1].time).toBe(candles[33].openTime);

		// Press Backspace while selected -> deletes Rectangle and calls DELETE /api/drawings/:id
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));

		await expect.poll(() => deleteCalls.length).toBe(1);
		expect(deleteCalls[0]).toContain(`/api/drawings/${rectId}`);
		await expect
			.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
			.toBe('0');
	});

	it('persists floating toolbar style edits via PATCH, deletes via toolbar button, and inherits sticky default style across page remounts', async () => {
		window.localStorage.removeItem('tradingeye:rectangle-style');
		const candles = makeCandles(86400, 40);
		const rectId = 'rect-style-page-1';
		const initialRect: Drawing = {
			id: rectId,
			pair: 'BTC/USD',
			type: 'rectangle',
			points: [
				{ time: candles[20].openTime, price: candles[39].high + 200 },
				{ time: candles[30].openTime, price: candles[39].low - 200 }
			],
			style: {
				borderColor: '#2962ff',
				borderOpacity: 1,
				borderWidth: 2,
				fillColor: '#2962ff',
				fillOpacity: 0.2
			},
			createdAt: 1000,
			updatedAt: 1000
		};

		const patchCalls: Array<{
			url: string;
			body: { style?: RectangleDrawing['style'] };
		}> = [];
		const deleteCalls: string[] = [];
		const postBodies: Array<Record<string, unknown>> = [];

		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			const method = init?.method ?? 'GET';

			if (urlStr.includes(`/api/drawings/${rectId}`) && method === 'PATCH') {
				const rawBody = typeof init?.body === 'string' ? init.body : '{}';
				const body = JSON.parse(rawBody) as { style?: RectangleDrawing['style'] };
				patchCalls.push({ url: urlStr, body });
				return Promise.resolve(
					new Response(
						JSON.stringify({
							...initialRect,
							style: body.style ?? initialRect.style,
							updatedAt: 2000
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					)
				);
			}

			if (urlStr.includes(`/api/drawings/${rectId}`) && method === 'DELETE') {
				deleteCalls.push(urlStr);
				return Promise.resolve(new Response(null, { status: 204 }));
			}

			if (urlStr.includes('/api/drawings') && method === 'POST') {
				const rawBody = typeof init?.body === 'string' ? init.body : '{}';
				const body = JSON.parse(rawBody) as Record<string, unknown>;
				postBodies.push(body);
				return Promise.resolve(
					new Response(
						JSON.stringify({
							id: 'rect-created-sticky',
							...body,
							createdAt: 3000,
							updatedAt: 3000
						}),
						{ status: 201, headers: { 'content-type': 'application/json' } }
					)
				);
			}

			return Promise.resolve(
				new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 })
			);
		});

		const host1 = document.createElement('div');
		host1.style.width = '1000px';
		host1.style.height = '600px';
		document.body.appendChild(host1);
		hosts.push(host1);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		try {
			const mounted1 = await render(Page, {
				target: host1,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles,
						drawings: [initialRect],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});

			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

			const canvas1 = host1.querySelector(
				'[data-testid="candlestick-canvas"]'
			) as HTMLCanvasElement;
			const rect1 = canvas1.getBoundingClientRect();
			const plotWidth = rect1.width - 76;
			const leftBorderX = plotWidth - (47 - 20 + 0.5) * 10;
			const midY = (rect1.height - 28) / 2;

			// Click left border to select Rectangle -> floating toolbar appears
			canvas1.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 60,
					button: 0,
					clientX: rect1.left + leftBorderX,
					clientY: rect1.top + midY,
					bubbles: true
				})
			);
			canvas1.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 60,
					button: 0,
					clientX: rect1.left + leftBorderX,
					clientY: rect1.top + midY,
					bubbles: true
				})
			);

			await expect
				.poll(() => host1.querySelector('[data-testid="rectangle-floating-toolbar"]'))
				.not.toBeNull();

			const borderColor = host1.querySelector(
				'[data-testid="toolbar-border-color"]'
			) as HTMLInputElement;
			const borderOpacity = host1.querySelector(
				'[data-testid="toolbar-border-opacity"]'
			) as HTMLInputElement;
			const fillColor = host1.querySelector(
				'[data-testid="toolbar-fill-color"]'
			) as HTMLInputElement;
			const fillOpacity = host1.querySelector(
				'[data-testid="toolbar-fill-opacity"]'
			) as HTMLInputElement;

			borderColor.value = '#e91e63';
			borderColor.dispatchEvent(new Event('input', { bubbles: true }));
			borderColor.dispatchEvent(new Event('change', { bubbles: true }));

			borderOpacity.value = '60';
			borderOpacity.dispatchEvent(new Event('input', { bubbles: true }));
			borderOpacity.dispatchEvent(new Event('change', { bubbles: true }));

			fillColor.value = '#ffeb3b';
			fillColor.dispatchEvent(new Event('input', { bubbles: true }));
			fillColor.dispatchEvent(new Event('change', { bubbles: true }));

			fillOpacity.value = '35';
			fillOpacity.dispatchEvent(new Event('input', { bubbles: true }));
			fillOpacity.dispatchEvent(new Event('change', { bubbles: true }));

			const expectedStyle = {
				borderColor: '#e91e63',
				borderOpacity: 0.6,
				borderWidth: 2,
				fillColor: '#ffeb3b',
				fillOpacity: 0.35
			};

			await expect.poll(() => patchCalls[patchCalls.length - 1]?.body.style).toEqual(expectedStyle);

			// Delete via floating toolbar button -> DELETE /api/drawings/:id
			const deleteBtn = host1.querySelector(
				'[data-testid="toolbar-delete-btn"]'
			) as HTMLButtonElement;
			deleteBtn.click();

			await expect.poll(() => deleteCalls.length).toBe(1);
			expect(deleteCalls[0]).toContain(`/api/drawings/${rectId}`);
			await expect
				.poll(() => host1.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
				.toBe('0');
			expect(host1.querySelector('[data-testid="rectangle-floating-toolbar"]')).toBeNull();

			await mounted1.unmount();
			host1.remove();

			// Remount Page -> draw new Rectangle -> inherits sticky default style from localStorage
			const host2 = document.createElement('div');
			host2.style.width = '1000px';
			host2.style.height = '600px';
			document.body.appendChild(host2);
			hosts.push(host2);

			await render(Page, {
				target: host2,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles,
						drawings: [],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});

			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

			(host2.querySelector('[data-testid="tool-rectangle"]') as HTMLButtonElement).click();
			await new Promise((r) => requestAnimationFrame(r));
			const canvas2 = host2.querySelector(
				'[data-testid="candlestick-canvas"]'
			) as HTMLCanvasElement;
			const rect2 = canvas2.getBoundingClientRect();

			canvas2.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 61,
					button: 0,
					clientX: rect2.left + 220,
					clientY: rect2.top + 140,
					bubbles: true
				})
			);
			canvas2.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 61,
					button: 0,
					clientX: rect2.left + 220,
					clientY: rect2.top + 140,
					bubbles: true
				})
			);
			canvas2.dispatchEvent(
				new PointerEvent('pointermove', {
					pointerId: 61,
					clientX: rect2.left + 360,
					clientY: rect2.top + 250,
					bubbles: true
				})
			);
			canvas2.dispatchEvent(
				new PointerEvent('pointerdown', {
					pointerId: 62,
					button: 0,
					clientX: rect2.left + 360,
					clientY: rect2.top + 250,
					bubbles: true
				})
			);
			canvas2.dispatchEvent(
				new PointerEvent('pointerup', {
					pointerId: 62,
					button: 0,
					clientX: rect2.left + 360,
					clientY: rect2.top + 250,
					bubbles: true
				})
			);

			await expect.poll(() => postBodies.length).toBe(1);
			expect(postBodies[0].style).toEqual(expectedStyle);
		} finally {
			window.localStorage.removeItem('tradingeye:rectangle-style');
		}
	});

	it('opens Rectangle Settings modal via double-click and gear button, persists Style and Local/UTC Coordinates via PATCH, rejects invalid inputs, and suppresses shortcuts', async () => {
		window.localStorage.removeItem('tradingeye:rectangle-style');
		window.localStorage.removeItem('ai-tradingeye:timezone');
		const candles = makeCandles(86400, 40);
		const rectId = 'rect-settings-page-1';
		let serverRect: RectangleDrawing = {
			id: rectId,
			pair: 'BTC/USD',
			type: 'rectangle',
			points: [
				{ time: candles[20].openTime, price: candles[39].high + 200 },
				{ time: candles[30].openTime, price: candles[39].low - 200 }
			],
			style: {
				borderColor: '#2962ff',
				borderOpacity: 1,
				borderWidth: 1,
				fillColor: '#2962ff',
				fillOpacity: 0.2
			},
			createdAt: 1000,
			updatedAt: 1000
		};

		const patchCalls: Array<{
			url: string;
			body: {
				style?: RectangleDrawing['style'];
				points?: RectangleDrawing['points'];
			};
		}> = [];
		const deleteCalls: string[] = [];

		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const urlStr =
				typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			const method = init?.method ?? 'GET';

			if (urlStr.includes(`/api/drawings/${rectId}`) && method === 'PATCH') {
				const rawBody = typeof init?.body === 'string' ? init.body : '{}';
				const body = JSON.parse(rawBody) as {
					style?: RectangleDrawing['style'];
					points?: RectangleDrawing['points'];
				};
				patchCalls.push({ url: urlStr, body });
				serverRect = {
					...serverRect,
					style: body.style ?? serverRect.style,
					points: body.points ?? serverRect.points,
					updatedAt: Date.now()
				};
				return Promise.resolve(
					new Response(JSON.stringify(serverRect), {
						status: 200,
						headers: { 'content-type': 'application/json' }
					})
				);
			}

			if (urlStr.includes(`/api/drawings/${rectId}`) && method === 'DELETE') {
				deleteCalls.push(urlStr);
				return Promise.resolve(new Response(null, { status: 204 }));
			}

			return Promise.resolve(
				new Response(JSON.stringify({ error: 'unexpected' }), { status: 404 })
			);
		});

		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);

		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });

		try {
			await render(Page, {
				target: host,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles,
						drawings: [serverRect],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});

			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

			const canvas = host.querySelector('[data-testid="candlestick-canvas"]') as HTMLCanvasElement;
			const rect = canvas.getBoundingClientRect();
			const plotWidth = rect.width - 76;
			const leftBorderX = plotWidth - (47 - 20 + 0.5) * 10;
			const midY = (rect.height - 28) / 2;

			// 1. Double-click Rectangle border -> selects it and opens Settings modal
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: rect.left + leftBorderX,
					clientY: rect.top + midY,
					bubbles: true
				})
			);

			await expect
				.poll(() => host.querySelector('[data-testid="rectangle-settings-modal"]'))
				.not.toBeNull();
			expect(host.querySelector('[data-testid="rectangle-floating-toolbar"]')).not.toBeNull();

			// 2. Shortcuts (Delete, Alt+R, 1) are suppressed while modal is open
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
			window.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true })
			);
			await new Promise((r) => requestAnimationFrame(r));
			expect(deleteCalls).toHaveLength(0);
			expect(
				host.querySelector('[data-testid="tool-rectangle"]')?.getAttribute('aria-pressed')
			).toBe('false');

			// 3. Escape closes modal WITHOUT deselecting the Rectangle
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			await expect
				.poll(() => host.querySelector('[data-testid="rectangle-settings-modal"]'))
				.toBeNull();
			expect(host.querySelector('[data-testid="rectangle-floating-toolbar"]')).not.toBeNull();

			// 4. Re-open via floating toolbar gear button
			(host.querySelector('[data-testid="toolbar-settings-btn"]') as HTMLButtonElement).click();
			await expect
				.poll(() => host.querySelector('[data-testid="rectangle-settings-modal"]'))
				.not.toBeNull();

			// 5. Edit Style (including border width 3px) -> persists via PATCH and syncs localStorage
			const borderColor = host.querySelector(
				'[data-testid="settings-border-color"]'
			) as HTMLInputElement;
			const borderOpacity = host.querySelector(
				'[data-testid="settings-border-opacity"]'
			) as HTMLInputElement;
			const borderWidth3 = host.querySelector(
				'[data-testid="settings-border-width-3"]'
			) as HTMLButtonElement;
			const fillColor = host.querySelector(
				'[data-testid="settings-fill-color"]'
			) as HTMLInputElement;
			const fillOpacity = host.querySelector(
				'[data-testid="settings-fill-opacity"]'
			) as HTMLInputElement;

			borderColor.value = '#ab47bc';
			borderColor.dispatchEvent(new Event('input', { bubbles: true }));
			borderColor.dispatchEvent(new Event('change', { bubbles: true }));

			borderOpacity.value = '85';
			borderOpacity.dispatchEvent(new Event('input', { bubbles: true }));
			borderOpacity.dispatchEvent(new Event('change', { bubbles: true }));

			fillColor.value = '#26c6da';
			fillColor.dispatchEvent(new Event('input', { bubbles: true }));
			fillColor.dispatchEvent(new Event('change', { bubbles: true }));

			fillOpacity.value = '40';
			fillOpacity.dispatchEvent(new Event('input', { bubbles: true }));
			fillOpacity.dispatchEvent(new Event('change', { bubbles: true }));

			borderWidth3.click();

			const expectedStyle = {
				borderColor: '#ab47bc',
				borderOpacity: 0.85,
				borderWidth: 3,
				fillColor: '#26c6da',
				fillOpacity: 0.4
			};
			await expect.poll(() => patchCalls[patchCalls.length - 1]?.body.style).toEqual(expectedStyle);
			expect(JSON.parse(window.localStorage.getItem('tradingeye:rectangle-style') ?? '{}')).toEqual(
				expectedStyle
			);

			// 6. Edit Coordinates in Local timezone -> persists UTC Unix seconds via PATCH
			const price1Input = host.querySelector(
				'[data-testid="settings-price-1"]'
			) as HTMLInputElement;
			const price2Input = host.querySelector(
				'[data-testid="settings-price-2"]'
			) as HTMLInputElement;
			const time1Input = host.querySelector('[data-testid="settings-time-1"]') as HTMLInputElement;
			const time2Input = host.querySelector('[data-testid="settings-time-2"]') as HTMLInputElement;
			const applyBtn = host.querySelector(
				'[data-testid="settings-apply-coordinates"]'
			) as HTMLButtonElement;

			expect(
				host.querySelector('[data-testid="settings-timezone-badge"]')?.textContent?.trim()
			).toBe('Local');

			const setInput = (el: HTMLInputElement, val: string) => {
				el.value = val;
				el.dispatchEvent(new Event('input', { bubbles: true }));
			};

			setInput(price1Input, '44123.5');
			setInput(price2Input, '40250.5');
			setInput(time1Input, '2024-01-16 09:30');
			setInput(time2Input, '2024-01-24 15:45');
			await new Promise((r) => requestAnimationFrame(r));
			applyBtn.click();

			const expectedLocalTime1Utc = Math.floor(new Date(2024, 0, 16, 9, 30, 0).getTime() / 1000);
			const expectedLocalTime2Utc = Math.floor(new Date(2024, 0, 24, 15, 45, 0).getTime() / 1000);
			await expect
				.poll(() => patchCalls[patchCalls.length - 1]?.body.points)
				.toEqual([
					{ time: expectedLocalTime1Utc, price: 44123.5 },
					{ time: expectedLocalTime2Utc, price: 40250.5 }
				]);

			// 7. Invalid coordinates show validation error and send NO PATCH request
			const patchCountBeforeInvalid = patchCalls.length;
			setInput(price1Input, '-10');
			await new Promise((r) => requestAnimationFrame(r));
			applyBtn.click();
			await expect
				.poll(() => host.querySelector('[data-testid="settings-coordinates-error"]'))
				.not.toBeNull();
			expect(patchCalls).toHaveLength(patchCountBeforeInvalid);

			setInput(price1Input, '44123.5');
			setInput(time1Input, 'bad-date');
			await new Promise((r) => requestAnimationFrame(r));
			applyBtn.click();
			await expect
				.poll(() => host.querySelector('[data-testid="settings-coordinates-error"]'))
				.not.toBeNull();
			expect(patchCalls).toHaveLength(patchCountBeforeInvalid);

			// 8. Switch chart TimezoneToggle to UTC -> modal switches to UTC and persists UTC timestamps
			(host.querySelector('[data-testid="tz-utc"]') as HTMLButtonElement).click();
			await expect
				.poll(() =>
					host.querySelector('[data-testid="settings-timezone-badge"]')?.textContent?.trim()
				)
				.toBe('UTC');

			setInput(price1Input, '45000');
			setInput(price2Input, '41000');
			setInput(time1Input, '2024-01-18 12:00');
			setInput(time2Input, '2024-01-26 00:00');
			await new Promise((r) => requestAnimationFrame(r));
			applyBtn.click();

			await expect
				.poll(() => patchCalls[patchCalls.length - 1]?.body.points)
				.toEqual([
					{ time: Date.UTC(2024, 0, 18, 12, 0, 0) / 1000, price: 45000 },
					{ time: Date.UTC(2024, 0, 26, 0, 0, 0) / 1000, price: 41000 }
				]);

			// 9. Close via button dismisses modal without deselecting
			(host.querySelector('[data-testid="settings-close-btn"]') as HTMLButtonElement).click();
			await expect
				.poll(() => host.querySelector('[data-testid="rectangle-settings-modal"]'))
				.toBeNull();
			expect(host.querySelector('[data-testid="rectangle-floating-toolbar"]')).not.toBeNull();
		} finally {
			window.localStorage.removeItem('tradingeye:rectangle-style');
			window.localStorage.removeItem('ai-tradingeye:timezone');
		}
	});

	it.each(['toolbar', 'Delete', 'Backspace'])(
		'selects, drags, cancels and extends Fibonacci Retracement, with optimistic %s deletion and rollback',
		async (deleteMethod) => {
			window.localStorage.removeItem('tradingeye:fibonacci-retracement-style');
			window.localStorage.removeItem('tradingeye:price-scale');
			const patches: Array<{ points?: Drawing['points']; style?: Drawing['style'] }> = [];
			let saved: Drawing | undefined;
			let deleteCount = 0;
			let finishDelete: ((response: Response) => void) | undefined;
			const circles = vi.spyOn(CanvasRenderingContext2D.prototype, 'arc');
			const labels = vi.spyOn(CanvasRenderingContext2D.prototype, 'fillText');
			vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
				const body = JSON.parse(
					typeof init?.body === 'string' ? init.body : '{}'
				) as FibonacciRetracementDrawing;
				if (init?.method === 'POST')
					saved = {
						...body,
						style: { ...body.style, labelAlign: 'right' },
						id: 'fib-controls',
						createdAt: 1,
						updatedAt: 1
					};
				if (init?.method === 'PATCH') {
					expect(
						typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
					).toBe('/api/drawings/fib-controls');
					patches.push(body);
					saved = { ...saved, ...body };
				}
				if (init?.method === 'DELETE') {
					expect(
						typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
					).toBe('/api/drawings/fib-controls');
					deleteCount++;
					return new Promise<Response>((resolve) => {
						finishDelete = resolve;
					});
				}
				return Promise.resolve(new Response(JSON.stringify(saved ?? {}), { status: 200 }));
			});
			const host = document.createElement('div');
			host.style.width = '1000px';
			host.style.height = '600px';
			document.body.appendChild(host);
			hosts.push(host);
			configureKrakenWsDefaults({ webSocketFactory: createFakeWsHarness().webSocketFactory });
			await render(Page, {
				target: host,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles: makeCandles(86400, 40),
						drawings: [],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			// Place at known plot coordinates; horizontal placement snaps by at most 5px.
			const pointer = (type: string, x: number, y: number, pointerId = 90) =>
				canvas.dispatchEvent(
					new PointerEvent(type, {
						pointerId,
						button: 0,
						clientX: rect.left + x,
						clientY: rect.top + y,
						bubbles: true
					})
				);
			const click = (x: number, y: number) => {
				pointer('pointerdown', x, y);
				pointer('pointerup', x, y);
			};
			(
				host.querySelector('[data-testid="tool-fibonacci-retracement"]') as HTMLButtonElement
			).click();
			await new Promise((r) => requestAnimationFrame(r));
			click(230, 160);
			pointer('pointermove', 430, 360);
			click(430, 360);
			await expect.poll(() => saved?.type).toBe('fibonacci_retracement');
			const original = saved!.points;
			click(290, 160);
			await expect
				.poll(() => host.querySelector('[data-testid="fibonacci-floating-toolbar"]'))
				.not.toBeNull();

			await expect
				.poll(() => circles.mock.calls.slice(-2).map((args) => args[1]))
				.toEqual([expect.closeTo(160), expect.closeTo(360)]);
			expect(circles.mock.calls.slice(-2).map((args) => args[2])).toEqual([4, 4]);
			// Every cancellation path restores both anchors and sends no PATCH, for both body and handle drags.
			for (const [x, y] of [
				[230, 160],
				[320, 220]
			]) {
				for (const cancel of ['Escape', 'pointercancel', 'pinch']) {
					pointer('pointerdown', x, y);
					pointer('pointermove', x + 20, y + 20);
					if (cancel === 'Escape')
						window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
					if (cancel === 'pointercancel') pointer('pointercancel', x + 20, y + 20);
					if (cancel === 'pinch') {
						pointer('pointerdown', 500, 300, 91);
						pointer('pointerup', 500, 300, 91);
					}
					pointer('pointerup', x + 20, y + 20);
					await expect
						.poll(() => circles.mock.calls.slice(-2).map((args) => args[1]))
						.toEqual([expect.closeTo(160), expect.closeTo(360)]);
					expect(patches).toHaveLength(0);
				}
			}
			// Independent anchor drags: preserve the other anchor and snap three Candle slots right.
			pointer('pointerdown', 230, 160);
			pointer('pointermove', 260, 140);
			pointer('pointerup', 260, 140);
			await expect.poll(() => patches.length).toBe(1);
			expect(patches[0].points?.[0].time).toBe(original[0].time + 3 * 86400);
			expect(patches[0].points?.[1]).toEqual(original[1]);
			pointer('pointerdown', 430, 360);
			pointer('pointermove', 450, 340);
			pointer('pointerup', 450, 340);
			await expect.poll(() => patches.length).toBe(2);
			expect(patches[1].points?.[1].time).toBe(original[1].time + 2 * 86400);
			const beforeMove = saved!.points;
			pointer('pointerdown', 320, 220);
			pointer('pointermove', 340, 230);
			pointer('pointerup', 340, 230);
			await expect.poll(() => patches.length).toBe(3);
			expect(patches[2].points?.[0].time).toBe(beforeMove[0].time + 2 * 86400);
			expect(patches[2].points?.[1].time).toBe(beforeMove[1].time + 2 * 86400);
			expect(patches[2].points![0].price - beforeMove[0].price).toBeCloseTo(
				patches[2].points![1].price - beforeMove[1].price
			);
			const extend = host.querySelector('[aria-label="Extend Right"]') as HTMLButtonElement;
			extend.click();
			await expect.poll(() => patches[3]?.style).toMatchObject({ extendRight: true });
			await expect
				.element(page.getByRole('button', { name: 'Extend Right', exact: true }))
				.toHaveAttribute('aria-pressed', 'true');
			await expect
				.poll(() => labels.mock.calls.filter(([text]) => text.startsWith('0.618 (')).at(-1)?.[1])
				.toBeCloseTo(rect.width - 80);
			const toolbar = host
				.querySelector('[data-testid="fibonacci-floating-toolbar"]')!
				.getBoundingClientRect();
			expect(toolbar.left).toBeGreaterThanOrEqual(rect.left);
			expect(toolbar.right).toBeLessThanOrEqual(rect.right - 76);
			expect(toolbar.top).toBeGreaterThanOrEqual(rect.top);
			expect(toolbar.bottom).toBeLessThanOrEqual(rect.bottom - 28);
			// Even when the selected Drawing is dragged beyond the visible plot, the full toolbar stays inside it.
			pointer('pointerdown', 340, 230);
			pointer('pointermove', 1340, 230);
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			expect(
				host.querySelector('[data-testid="fibonacci-floating-toolbar"]')!.getBoundingClientRect()
					.right
			).toBeLessThanOrEqual(rect.right - 76);
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			pointer('pointerup', 1340, 230);
			expect(patches).toHaveLength(4);
			const remove = () => {
				if (deleteMethod === 'toolbar')
					(
						host.querySelector('[aria-label="Delete Fibonacci Retracement"]') as HTMLButtonElement
					).click();
				else
					window.dispatchEvent(new KeyboardEvent('keydown', { key: deleteMethod, bubbles: true }));
			};
			remove();
			await expect.poll(() => deleteCount).toBe(1);
			await expect
				.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
				.toBe('0');
			finishDelete!(new Response(null, { status: 500 }));
			await expect
				.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
				.toBe('1');
			expect(host.querySelector('[data-testid="fibonacci-floating-toolbar"]')).toBeNull();
			await expect
				.poll(() => host.querySelector('[data-testid="drawing-deletion-error"]')?.textContent)
				.toContain('Unable to delete Drawing.');
			click(350, 150);
			await expect
				.poll(() => host.querySelector('[data-testid="fibonacci-floating-toolbar"]'))
				.not.toBeNull();
			remove();
			await expect.poll(() => deleteCount).toBe(2);
			finishDelete!(new Response(null, { status: 204 }));
			await expect
				.poll(() => host.querySelector('.chart-container')?.getAttribute('data-drawing-count'))
				.toBe('0');
			expect(host.querySelector('[data-testid="fibonacci-floating-toolbar"]')).toBeNull();
		}
	);
	async function renderFibonacciSettingsPage(storedStyle?: string) {
		window.localStorage.removeItem('ai-tradingeye:timezone');
		if (storedStyle === undefined)
			window.localStorage.removeItem('tradingeye:fibonacci-retracement-style');
		else window.localStorage.setItem('tradingeye:fibonacci-retracement-style', storedStyle);
		window.localStorage.removeItem('tradingeye:price-scale');
		const patches: Array<{ points?: Drawing['points']; style?: Drawing['style'] }> = [];
		let saved: Drawing | undefined;
		const postStyles: FibonacciRetracementStyle[] = [];

		vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
			const body = JSON.parse(
				typeof init?.body === 'string' ? init.body : '{}'
			) as FibonacciRetracementDrawing;
			if (init?.method === 'POST') {
				postStyles.push(body.style);
				saved = {
					...body,
					style: { ...body.style, labelAlign: 'right' },
					id: postStyles.length === 1 ? 'fib-settings' : 'fib-new',
					createdAt: 1,
					updatedAt: 1
				};
			}
			if (init?.method === 'PATCH') {
				expect(
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
				).toBe('/api/drawings/fib-settings');
				patches.push(body);
				saved = { ...saved, ...body };
			}
			return Promise.resolve(new Response(JSON.stringify(saved ?? {}), { status: 200 }));
		});
		const host = document.createElement('div');
		host.style.width = '1000px';
		host.style.height = '600px';
		document.body.appendChild(host);
		hosts.push(host);
		configureKrakenWsDefaults({ webSocketFactory: createFakeWsHarness().webSocketFactory });
		const mounted = await render(Page, {
			target: host,
			props: {
				data: {
					pair: 'BTC/USD',
					timeframe: '1D',
					candles: makeCandles(86400, 40),
					drawings: [],
					stale: false,
					error: null,
					pairs: SAMPLE_PAIRS,
					pairsStale: false,
					priceDecimals: 1
				},
				params: {},
				form: undefined
			}
		});
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		const canvas = host.querySelector('canvas')!;
		const rect = canvas.getBoundingClientRect();
		// Place at known plot coordinates; horizontal placement snaps by at most 5px.
		const pointer = (type: string, x: number, y: number, pointerId = 90) =>
			canvas.dispatchEvent(
				new PointerEvent(type, {
					pointerId,
					button: 0,
					clientX: rect.left + x,
					clientY: rect.top + y,
					bubbles: true
				})
			);
		const click = (x: number, y: number) => {
			pointer('pointerdown', x, y);
			pointer('pointerup', x, y);
		};
		(host.querySelector('[data-testid="tool-fibonacci-retracement"]') as HTMLButtonElement).click();
		await new Promise((r) => requestAnimationFrame(r));
		click(230, 160);
		pointer('pointermove', 430, 360);
		click(430, 360);
		await expect.poll(() => saved?.type).toBe('fibonacci_retracement');
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		return {
			host,
			canvas,
			rect,
			patches,
			postStyles,
			click,
			pointer,
			mounted,
			get saved() {
				return saved;
			}
		};
	}

	it('opens Fibonacci Settings from unselected interior and gear and flushes live style changes on close', async () => {
		const fixture = await renderFibonacciSettingsPage();
		const { host, canvas, rect, patches, postStyles, click } = fixture;
		const originalPoints = fixture.saved!.points.map((point) => ({ ...point }));
		canvas.dispatchEvent(
			new MouseEvent('dblclick', {
				clientX: rect.left + 300,
				clientY: rect.top + 220,
				bubbles: true
			})
		);
		await expect
			.poll(() => host.querySelector('[data-testid="fibonacci-settings-modal"]'))
			.not.toBeNull();
		(host.querySelector('[aria-label="Reverse"]') as HTMLInputElement).click();
		(host.querySelector('[aria-label="Close settings"]') as HTMLButtonElement).click();
		await expect.poll(() => patches.at(-1)?.style).toMatchObject({ reverse: true });
		expect(fixture.saved!.points).toEqual(originalPoints);
		(
			host.querySelector('[aria-label="Fibonacci Retracement Settings"]') as HTMLButtonElement
		).click();
		await expect
			.poll(() => host.querySelector('[data-testid="fibonacci-settings-modal"]'))
			.not.toBeNull();
		const change = (label: string, value: string) => {
			const input = host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
			input.value = value;
			input.dispatchEvent(new Event('input', { bubbles: true }));
			input.dispatchEvent(new Event('change', { bubbles: true }));
		};
		for (const label of [
			'Show trendline',
			'Extend Left',
			'Extend Right',
			'Show labels',
			'Show prices',
			'Use one color'
		]) {
			(host.querySelector(`[aria-label="${label}"]`) as HTMLInputElement).click();
			await new Promise((r) => requestAnimationFrame(r));
		}
		await page.getByRole('button', { name: '4px', exact: true }).click();
		await new Promise((r) => requestAnimationFrame(r));
		change('Background opacity', '0');
		await new Promise((r) => requestAnimationFrame(r));
		change('Single color', '#123456');
		await new Promise((r) => requestAnimationFrame(r));
		await page.getByRole('button', { name: 'Percent', exact: true }).click();
		await new Promise((r) => requestAnimationFrame(r));
		await page.getByRole('button', { name: 'Left', exact: true }).click();
		await expect
			.poll(() => patches.at(-1)?.style)
			.toMatchObject({
				reverse: true,
				showTrendline: false,
				extendLeft: true,
				extendRight: true,
				showLabels: false,
				showPrices: false,
				useSingleColor: true,
				singleColor: '#123456',
				lineWidth: 4,
				backgroundOpacity: 0,
				labelFormat: 'percent',
				labelAlign: 'left'
			});
		await page.getByRole('tab', { name: 'Levels', exact: true }).click();
		change('Level 1 ratio', '-0.272');
		await new Promise((r) => requestAnimationFrame(r));
		change('Level 1 color', '#abcdef');
		await new Promise((r) => requestAnimationFrame(r));
		(host.querySelector('[aria-label="Level 2 enabled"]') as HTMLInputElement).click();
		await expect
			.poll(() => patches.at(-1)?.style)
			.toMatchObject({
				levels: [
					{ ratio: -0.272, enabled: true, color: '#abcdef' },
					{ ratio: 0.236, enabled: false, color: '#f23645' },
					...DEFAULT_FIBONACCI_RETRACEMENT_STYLE.levels.slice(2)
				]
			});
		for (let i = 0; i < 13; i++) {
			(host.querySelector('[aria-label="Add level"]') as HTMLButtonElement).click();
			await new Promise((r) => requestAnimationFrame(r));
		}
		expect((host.querySelector('[aria-label="Add level"]') as HTMLButtonElement).disabled).toBe(
			true
		);
		await expect
			.poll(() => (patches.at(-1)?.style as FibonacciRetracementStyle)?.levels.length)
			.toBe(24);
		(host.querySelector('[aria-label="Remove level 24"]') as HTMLButtonElement).click();
		await expect
			.poll(() => (patches.at(-1)?.style as FibonacciRetracementStyle)?.levels.length)
			.toBe(23);
		(host.querySelector('[aria-label="Reset levels"]') as HTMLButtonElement).click();
		await expect
			.poll(() => (patches.at(-1)?.style as FibonacciRetracementStyle)?.levels)
			.toEqual(DEFAULT_FIBONACCI_RETRACEMENT_STYLE.levels);
		await page.getByRole('tab', { name: 'Coordinates', exact: true }).click();
		const coordinatesBefore = fixture.saved!.points;
		change('Point 1 price', '44123.123456789');
		change('Point 2 price', '40250.5');
		change('Point 1 time', '2024-01-18 12:34:56');
		change('Point 2 time', '2024-01-26 01:02:03');
		expect(fixture.saved!.points).toEqual(coordinatesBefore);
		await new Promise((r) => requestAnimationFrame(r));
		(host.querySelector('[aria-label="Apply Coordinates"]') as HTMLButtonElement).click();
		await expect
			.poll(() => patches.at(-1)?.points)
			.toEqual([
				{ time: new Date(2024, 0, 18, 12, 34, 56).getTime() / 1000, price: 44123.123456789 },
				{ time: new Date(2024, 0, 26, 1, 2, 3).getTime() / 1000, price: 40250.5 }
			]);
		change('Point 1 price', '-1');
		await new Promise((r) => requestAnimationFrame(r));
		(host.querySelector('[aria-label="Apply Coordinates"]') as HTMLButtonElement).click();
		await expect.poll(() => host.querySelector('[role="alert"]')).not.toBeNull();
		change('Point 1 price', '44123.123456789');
		(host.querySelector('[data-testid="tz-utc"]') as HTMLButtonElement).click();
		await expect
			.poll(() => host.querySelector('[data-testid="fibonacci-timezone"]')?.textContent?.trim())
			.toBe('UTC');
		change('Point 1 time', '2024-01-18 12:00:01');
		await new Promise((r) => requestAnimationFrame(r));
		(host.querySelector('[aria-label="Apply Coordinates"]') as HTMLButtonElement).click();
		await expect
			.poll(() => patches.at(-1)?.points?.[0])
			.toEqual({ time: 1705579201, price: 44123.123456789 });
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		await expect
			.poll(() => host.querySelector('[data-testid="fibonacci-settings-modal"]'))
			.toBeNull();
		const lastStyle = (fixture.saved as FibonacciRetracementDrawing).style;
		expect(
			JSON.parse(window.localStorage.getItem('tradingeye:fibonacci-retracement-style') ?? 'null')
		).toEqual(lastStyle);
		(host.querySelector('[data-testid="tool-fibonacci-retracement"]') as HTMLButtonElement).click();
		await new Promise((r) => requestAnimationFrame(r));
		click(250, 150);
		click(400, 350);
		await expect.poll(() => postStyles[1]).toEqual(lastStyle);
	});

	it.each([
		[
			'partial',
			'{"reverse":true,"backgroundOpacity":0.25}',
			{ reverse: true, backgroundOpacity: 0.25 }
		],
		[
			'mixed valid and invalid',
			'{"reverse":true,"lineWidth":99,"levels":[{"ratio":"bad"}]}',
			{ reverse: true, lineWidth: 1 }
		],
		['malformed', '{broken', { reverse: false, lineWidth: 1 }]
	] as const)(
		'loads %s saved Fibonacci styles with validated fallback independently of Rectangle preferences',
		async (_, stored, expected) => {
			window.localStorage.setItem('tradingeye:rectangle-style', '{"borderColor":"#abcdef"}');
			const fixture = await renderFibonacciSettingsPage(stored);
			expect(fixture.postStyles[0]).toMatchObject({
				...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
				...expected
			});
			expect(window.localStorage.getItem('tradingeye:rectangle-style')).toBe(
				'{"borderColor":"#abcdef"}'
			);
		}
	);

	it.each(['backdrop', 'selection', 'unmount'] as const)(
		'flushes Fibonacci preview on %s and suppresses chart shortcuts while editing',
		async (boundary) => {
			const fixture = await renderFibonacciSettingsPage();
			const { host, canvas, rect, patches, click, mounted } = fixture;
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: rect.left + 300,
					clientY: rect.top + 220,
					bubbles: true
				})
			);
			await expect
				.poll(() => host.querySelector('[data-testid="fibonacci-settings-modal"]'))
				.not.toBeNull();
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
			window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', altKey: true, bubbles: true }));
			expect(
				host
					.querySelector('[data-testid="tool-fibonacci-retracement"]')
					?.getAttribute('aria-pressed')
			).toBe('false');
			expect(host.querySelector('.chart-container')?.getAttribute('data-drawing-count')).toBe('1');
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			(host.querySelector('[aria-label="Reverse"]') as HTMLInputElement).click();
			expect(patches).toHaveLength(0);
			if (boundary === 'unmount') await mounted.unmount();
			else if (boundary === 'selection') click(100, 100);
			else
				host
					.querySelector('[data-testid="fibonacci-settings-backdrop"]')!
					.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
			await vi.advanceTimersByTimeAsync(0);
			expect(patches).toHaveLength(1);
			expect(patches[0].style).toMatchObject({ reverse: true });
			if (boundary !== 'unmount')
				expect(host.querySelector('[data-testid="fibonacci-settings-modal"]')).toBeNull();
		}
	);

	it.each(['level', 'trendline', 'interior'] as const)(
		'opens Fibonacci Settings by double-clicking selected and unselected %s',
		async (target) => {
			const { host, canvas, rect, click } = await renderFibonacciSettingsPage();
			const [x, y] =
				target === 'level' ? [290, 160] : target === 'trendline' ? [290, 220] : [300, 220];
			for (const selected of [false, true]) {
				click(100, 100);
				if (selected) click(290, 160);
				canvas.dispatchEvent(
					new MouseEvent('dblclick', {
						clientX: rect.left + x,
						clientY: rect.top + y,
						bubbles: true
					})
				);
				await expect
					.poll(() => host.querySelector('[data-testid="fibonacci-settings-modal"]'))
					.not.toBeNull();
				(host.querySelector('[aria-label="Close settings"]') as HTMLButtonElement).click();
				await expect
					.poll(() => host.querySelector('[data-testid="fibonacci-settings-modal"]'))
					.toBeNull();
			}
		}
	);
	it('restores the saved Fibonacci style after remounting the full page', async () => {
		const fixture = await renderFibonacciSettingsPage();
		fixture.canvas.dispatchEvent(
			new MouseEvent('dblclick', {
				clientX: fixture.rect.left + 300,
				clientY: fixture.rect.top + 220,
				bubbles: true
			})
		);
		await expect
			.poll(() => fixture.host.querySelector('[data-testid="fibonacci-settings-modal"]'))
			.not.toBeNull();
		(fixture.host.querySelector('[aria-label="Reverse"]') as HTMLInputElement).click();
		await expect.poll(() => fixture.patches).toHaveLength(1);
		const stored = window.localStorage.getItem('tradingeye:fibonacci-retracement-style')!;
		await fixture.mounted.unmount();
		const remounted = await renderFibonacciSettingsPage(stored);
		expect(remounted.postStyles[0]).toMatchObject({ reverse: true });
	});

	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'shows immediate %s edits and visible update failure feedback through the page',
		async (type) => {
			const key =
				type === 'rectangle'
					? 'tradingeye:rectangle-style'
					: 'tradingeye:fibonacci-retracement-style';
			window.localStorage.removeItem(key);
			let saved: Drawing | undefined;
			let finishUpdate!: (response: Response) => void;
			let updateCount = 0;
			vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
				if (init?.method === 'POST') {
					saved = {
						...(JSON.parse(typeof init.body === 'string' ? init.body : '{}') as Drawing),
						id: 'update-feedback',
						createdAt: 1,
						updatedAt: 1
					};
					return Promise.resolve(new Response(JSON.stringify(saved)));
				}
				if (init?.method === 'PATCH') {
					updateCount++;
					return new Promise((resolve) => {
						finishUpdate = resolve;
					});
				}
				return Promise.resolve(new Response('{}'));
			});
			configureKrakenWsDefaults({ webSocketFactory: createFakeWsHarness().webSocketFactory });
			const host = document.createElement('div');
			host.style.width = '1000px';
			host.style.height = '600px';
			document.body.appendChild(host);
			hosts.push(host);
			await render(Page, {
				target: host,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles: makeCandles(86400, 40),
						drawings: [],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			const canvas = host.querySelector('canvas')!;
			const rect = canvas.getBoundingClientRect();
			const pointer = (event: string, x: number, y: number) =>
				canvas.dispatchEvent(
					new PointerEvent(event, {
						pointerId: 99,
						button: 0,
						clientX: rect.left + x,
						clientY: rect.top + y,
						bubbles: true
					})
				);
			const click = (x: number, y: number) => {
				pointer('pointerdown', x, y);
				pointer('pointerup', x, y);
			};
			(
				host.querySelector(
					`[data-testid="tool-${type === 'rectangle' ? 'rectangle' : 'fibonacci-retracement'}"]`
				) as HTMLButtonElement
			).click();
			await new Promise((r) => requestAnimationFrame(r));
			click(230, 160);
			pointer('pointermove', 430, 360);
			click(430, 360);
			await expect.poll(() => saved?.type).toBe(type);
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: rect.left + (type === 'rectangle' ? 230 : 300),
					clientY: rect.top + (type === 'rectangle' ? 250 : 220),
					bubbles: true
				})
			);
			await expect.element(page.getByRole('button', { name: '4px', exact: true })).toBeVisible();
			const width = page.getByRole('button', { name: '4px', exact: true });
			await width.click();
			await expect.element(width).toHaveAttribute('aria-pressed', 'true');
			await expect.poll(() => updateCount).toBe(1);
			expect(host.querySelector('[data-testid="drawing-update-error"]')).toBeNull();
			finishUpdate(new Response('{}', { status: 500 }));
			await expect
				.poll(() => host.querySelector('[data-testid="drawing-update-error"]')?.textContent)
				.toContain('Unable to save Drawing changes.');
			await expect.element(width).toHaveAttribute('aria-pressed', 'false');
			expect(JSON.parse(window.localStorage.getItem(key)!)).toMatchObject(
				type === 'rectangle' ? { borderWidth: 4 } : { lineWidth: 4 }
			);
			expect(updateCount).toBe(1);
			window.localStorage.removeItem(key);
		}
	);
	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'reports failed pending %s creation and removes its editing controls without retry',
		async (type) => {
			let finishCreate!: (response: Response) => void;
			let creates = 0;
			let updates = 0;
			vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
				if (init?.method === 'POST') {
					creates++;
					return new Promise((resolve) => {
						finishCreate = resolve;
					});
				}
				if (init?.method === 'PATCH') updates++;
				return Promise.resolve(new Response('{}'));
			});
			configureKrakenWsDefaults({ webSocketFactory: createFakeWsHarness().webSocketFactory });
			const host = document.createElement('div');
			host.style.cssText = 'width:1000px;height:600px';
			document.body.append(host);
			hosts.push(host);
			await render(Page, {
				target: host,
				props: {
					data: {
						pair: 'BTC/USD',
						timeframe: '1D',
						candles: makeCandles(86400, 40),
						drawings: [],
						stale: false,
						error: null,
						pairs: SAMPLE_PAIRS,
						pairsStale: false,
						priceDecimals: 1
					},
					params: {},
					form: undefined
				}
			});
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			const canvas = host.querySelector('canvas')!;
			const bounds = canvas.getBoundingClientRect();
			const pointer = (kind: string, x: number, y: number) =>
				canvas.dispatchEvent(
					new PointerEvent(kind, {
						pointerId: 99,
						button: 0,
						clientX: bounds.left + x,
						clientY: bounds.top + y,
						bubbles: true
					})
				);
			host
				.querySelector<HTMLButtonElement>(
					`[data-testid="tool-${type === 'rectangle' ? 'rectangle' : 'fibonacci-retracement'}"]`
				)!
				.click();
			await new Promise((r) => requestAnimationFrame(r));
			pointer('pointerdown', 230, 160);
			pointer('pointerup', 230, 160);
			pointer('pointermove', 430, 360);
			pointer('pointerdown', 430, 360);
			pointer('pointerup', 430, 360);
			await expect.poll(() => creates).toBe(1);
			canvas.dispatchEvent(
				new MouseEvent('dblclick', {
					clientX: bounds.left + (type === 'rectangle' ? 230 : 300),
					clientY: bounds.top + (type === 'rectangle' ? 250 : 220),
					bubbles: true
				})
			);
			await expect.element(page.getByRole('button', { name: '4px', exact: true })).toBeVisible();
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			await page.getByRole('button', { name: '4px', exact: true }).click();
			expect(updates).toBe(0);
			finishCreate(new Response('{}', { status: 500 }));
			await expect
				.poll(() => host.querySelector('[data-testid="drawing-creation-error"]')?.textContent)
				.toContain('Unable to create Drawing.');
			expect(host.querySelector('[role="dialog"]')).toBeNull();
			expect(host.querySelector('[role="toolbar"][data-suppress-chart-shortcuts]')).toBeNull();
			await vi.advanceTimersByTimeAsync(200);
			expect(creates).toBe(1);
			expect(updates).toBe(0);
		}
	);

	it('persists Reset defaults for Bollinger Bands and RSI Indicator Preferences across remount', async () => {
		localStorage.removeItem('tradingeye:bollinger');
		localStorage.removeItem(RSI_STORAGE_KEY);
		const { webSocketFactory } = createFakeWsHarness();
		configureKrakenWsDefaults({ webSocketFactory });
		const host = document.createElement('div');
		document.body.appendChild(host);
		hosts.push(host);
		const props = {
			data: {
				pair: 'BTC/USD',
				timeframe: '1D' as const,
				candles: makeCandles(86400),
				drawings: [],
				stale: false,
				error: null,
				pairs: SAMPLE_PAIRS,
				pairsStale: false,
				priceDecimals: 1
			},
			params: {},
			form: undefined
		};

		const mounted = await render(Page, { target: host, props });
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'Bollinger Bands' }).click();
		await page.getByRole('checkbox', { name: 'RSI' }).click();

		// Customize Bollinger Bands then Reset defaults
		await page.getByRole('button', { name: 'Bollinger Bands settings', exact: true }).click();
		await page.getByRole('textbox', { name: 'Bollinger Bands length', exact: true }).fill('35');
		await page.getByRole('textbox', { name: 'Bollinger Bands multiplier', exact: true }).fill('3');
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(35, 3)');
		await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
		await expect
			.element(page.getByRole('textbox', { name: 'Bollinger Bands length', exact: true }))
			.toHaveValue('20');
		await expect
			.element(page.getByRole('textbox', { name: 'Bollinger Bands multiplier', exact: true }))
			.toHaveValue('2');
		await page.getByRole('button', { name: 'Done', exact: true }).click();

		// Customize RSI then Reset defaults
		await page.getByRole('button', { name: 'RSI Settings', exact: true }).click();
		await page.getByRole('textbox', { name: 'RSI length', exact: true }).fill('7');
		await page.getByRole('textbox', { name: 'Lower RSI threshold', exact: true }).fill('20');
		await page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }).click();
		await page.getByRole('tab', { name: 'Style', exact: true }).click();
		const lineSlider = host.querySelector<HTMLInputElement>(
			'input[aria-label="Normal RSI line transparency"]'
		)!;
		lineSlider.value = '55';
		lineSlider.dispatchEvent(new Event('input', { bubbles: true }));
		await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
		expect(lineSlider.value).toBe('0');
		await page.getByRole('tab', { name: 'Inputs', exact: true }).click();
		await expect
			.element(page.getByRole('textbox', { name: 'RSI length', exact: true }))
			.toHaveValue('14');
		await expect
			.element(page.getByRole('textbox', { name: 'Lower RSI threshold', exact: true }))
			.toHaveValue('30');
		await expect
			.element(page.getByRole('checkbox', { name: 'Regular RSI Divergence', exact: true }))
			.toBeChecked();
		await page.getByRole('button', { name: 'Done', exact: true }).click();

		// Remount and confirm defaults persisted with visibility intact
		await mounted.unmount();
		await render(Page, { target: host, props });
		await expect.element(page.getByTestId('bollinger-readout')).toMatchTextContent('(20, 2)');
		await expect.element(page.getByTestId('rsi-readout')).toMatchTextContent('RSI (14)');
	});

	it.each(['rectangle', 'fibonacci_retracement'] as const)(
		'persists Reset defaults for %s style without altering anchor coordinates',
		async (type) => {
			const storageKey =
				type === 'rectangle'
					? 'tradingeye:rectangle-style'
					: 'tradingeye:fibonacci-retracement-style';
			localStorage.removeItem(storageKey);
			const { installation, mount } = drawingTemplateInstallation(type);
			const customStyle =
				type === 'rectangle'
					? {
							borderColor: '#ff5722',
							borderOpacity: 0.5,
							borderWidth: 4,
							fillColor: '#00e676',
							fillOpacity: 0.7
						}
					: {
							...DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
							reverse: true,
							lineWidth: 4,
							levels: [{ ratio: 0.5, enabled: true, color: '#ff0000' }]
						};
			const mounted = await mount('reset-target', 'BTC/USD', '1D', customStyle);
			const originalPoints = structuredClone(mounted.drawing.points);

			await page.getByRole('button', { name: 'Reset defaults', exact: true }).click();
			const expectedStyle =
				type === 'rectangle' ? DEFAULT_RECTANGLE_STYLE : DEFAULT_FIBONACCI_RETRACEMENT_STYLE;
			await expect
				.poll(() => installation.drawings.get('reset-target')?.style)
				.toEqual(expectedStyle);
			expect(installation.drawings.get('reset-target')?.points).toEqual(originalPoints);
			expect(JSON.parse(localStorage.getItem(storageKey) ?? '{}')).toEqual(expectedStyle);
		}
	);
});
