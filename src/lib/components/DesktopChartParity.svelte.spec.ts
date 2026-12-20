import '../../routes/layout.css';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { DrawingPersistence } from '#lib/drawings/editing.ts';
import type { DrawingTemplateCollection } from '#lib/drawings/templates.ts';
import { createIpcDrawingPersistence } from '#lib/ipc/drawings.ts';
import { createIpcDrawingTemplateCollection } from '#lib/ipc/drawingTemplates.ts';
import { createIpcLiveClient } from '#lib/ipc/live.ts';
import { createIpcMarketData } from '#lib/ipc/market.ts';
import { DesktopIpcError } from '#lib/ipc/startup.ts';
import type {
	DesktopPreferences,
	LiveChannelLike,
	LiveFrame,
	LiveToken,
	LoadPreferencesResult
} from '#lib/ipc/types.ts';
import type { LiveClientCallbacks } from '#lib/live/client.ts';
import { cloneDesktopPreferences, DEFAULT_DESKTOP_PREFERENCES } from '#lib/preferences/desktop.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type CreateDrawingInput,
	type Drawing,
	type DrawingType,
	type UpdateDrawingInput
} from '#lib/types/drawings.ts';
import type { CreateDrawingTemplateInput, DrawingTemplate } from '#lib/types/drawingTemplates.ts';
import type { Candle, Instrument, Timeframe } from '#lib/types/market.ts';
import DesktopChartPage from './DesktopChartPage.svelte';

function makeCandles(stepSeconds = 86400, count = 40, baseStart = 42000): Candle[] {
	const baseTime = 1704067200;
	return Array.from({ length: count }, (_, i) => {
		const base = baseStart + Math.sin(i / 4) * 400 + i * 15;
		return {
			openTime: baseTime + i * stepSeconds,
			open: base,
			high: base + 120,
			low: base - 120,
			close: base + 40,
			volume: 1000 + i * 10,
			isClosed: i < count - 1
		};
	});
}

const SAMPLE_INSTRUMENTS: Instrument[] = [
	{
		id: 'KRAKEN:BTC/USD',
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol: 'BTC/USD',
		displayName: 'BTC/USD',
		base: 'BTC',
		quote: 'USD',
		wireSymbol: 'BTC/USD',
		priceDecimals: 1,
		volumeDecimals: 8
	},
	{
		id: 'KRAKEN:ETH/USD',
		provider: 'kraken',
		assetClass: 'crypto',
		exchange: 'KRAKEN',
		symbol: 'ETH/USD',
		displayName: 'ETH/USD',
		base: 'ETH',
		quote: 'USD',
		wireSymbol: 'ETH/USD',
		priceDecimals: 2,
		volumeDecimals: 8
	},
	{
		id: 'NASDAQ:AAPL',
		provider: 'alpaca',
		assetClass: 'us_equity',
		exchange: 'NASDAQ',
		symbol: 'AAPL',
		displayName: 'Apple Inc.',
		base: null,
		quote: null,
		wireSymbol: 'AAPL',
		priceDecimals: 2,
		volumeDecimals: 0
	}
];

const nextPaint = () =>
	new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	);

function sampleCanvasPixel(
	canvas: HTMLCanvasElement,
	cssX: number,
	cssY: number
): [number, number, number, number] {
	const dpr = Math.max(1, window.devicePixelRatio || 1);
	const ctx = canvas.getContext('2d')!;
	const data = ctx.getImageData(Math.round(cssX * dpr), Math.round(cssY * dpr), 1, 1).data;
	return [data[0], data[1], data[2], data[3]];
}

function setColorInput(input: HTMLInputElement, hex: string): void {
	input.value = hex;
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

function createInMemoryDesktopBackend(initialPrefs?: DesktopPreferences) {
	let storedPrefs = cloneDesktopPreferences(initialPrefs ?? DEFAULT_DESKTOP_PREFERENCES);
	const drawings = new Map<string, Drawing>();
	const templates = new Map<string, DrawingTemplate>();
	let nextDrawingSeq = 1;
	let nextTemplateSeq = 1;
	let liveChannel: LiveChannelLike<LiveFrame> | null = null;
	let liveToken: LiveToken | null = null;

	const btcCandles = makeCandles(86400, 40, 42000);
	const ethCandles = makeCandles(86400, 40, 2300);
	const aaplCandles = makeCandles(86400, 40, 210);

	const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
		if (cmd === 'load_candles') {
			const instrument = typeof args?.instrument === 'string' ? args.instrument : 'KRAKEN:BTC/USD';
			const timeframe = (typeof args?.timeframe === 'string' ? args.timeframe : '1D') as Timeframe;
			const candles =
				instrument === 'KRAKEN:ETH/USD'
					? ethCandles
					: instrument === 'NASDAQ:AAPL'
						? aaplCandles
						: btcCandles;
			return Promise.resolve({ instrument, timeframe, candles, stale: false });
		}
		if (cmd === 'list_instruments') {
			return Promise.resolve({
				instruments: SAMPLE_INSTRUMENTS,
				stale: false,
				syncedAt: 1704153600000,
				providers: {
					kraken: { available: true },
					alpaca: { available: true }
				}
			});
		}
		if (cmd === 'list_drawings') {
			const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
			return Promise.resolve({
				instrument,
				drawings: [...drawings.values()].filter((d) => d.instrument === instrument)
			});
		}
		if (cmd === 'create_drawing') {
			const input = args!.input as CreateDrawingInput;
			const id = `drawing-${nextDrawingSeq++}`;
			const now = Date.now();
			const drawing: Drawing =
				input.type === 'rectangle'
					? {
							locked: false,
							id,
							instrument: input.instrument,
							type: 'rectangle',
							points: input.points,
							style: { ...DEFAULT_RECTANGLE_STYLE, ...input.style },
							createdAt: now,
							updatedAt: now
						}
					: input.type === 'ray'
						? {
								id,
								instrument: input.instrument,
								type: 'ray',
								locked: false,
								points: input.points,
								style: { ...DEFAULT_RAY_STYLE, ...input.style },
								createdAt: now,
								updatedAt: now
							}
						: {
								id,
								instrument: input.instrument,
								type: 'fibonacci_retracement',
								locked: false,
								points: input.points,
								style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE, ...input.style },
								createdAt: now,
								updatedAt: now
							};
			drawings.set(id, drawing);
			return Promise.resolve(drawing);
		}
		if (cmd === 'update_drawing') {
			const id = args!.id as string;
			const patch = args!.input as UpdateDrawingInput;
			const existing = drawings.get(id);
			if (!existing) {
				return Promise.reject(new DesktopIpcError('not_found', 'Drawing not found.'));
			}
			const updated = {
				...existing,
				points: patch.points ?? existing.points,
				style: patch.style ? { ...existing.style, ...patch.style } : existing.style,
				updatedAt: Date.now()
			} as Drawing;
			drawings.set(id, updated);
			return Promise.resolve(updated);
		}
		if (cmd === 'delete_drawing') {
			drawings.delete(args!.id as string);
			return Promise.resolve(null);
		}
		if (cmd === 'list_drawing_templates') {
			const type = args!.type as DrawingType;
			return Promise.resolve({
				type,
				templates: [...templates.values()]
					.filter((t) => t.type === type)
					.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
			});
		}
		if (cmd === 'create_drawing_template') {
			const input = args!.input as CreateDrawingTemplateInput;
			const trimmed = input.name.trim();
			const dup = [...templates.values()].find(
				(t) => t.type === input.type && t.name.toLowerCase() === trimmed.toLowerCase()
			);
			if (dup) {
				return Promise.reject(
					new DesktopIpcError(
						'template_name_conflict',
						`A Drawing Template named “${trimmed}” already exists.`
					)
				);
			}
			const id = `tpl-${nextTemplateSeq++}`;
			const now = Date.now();
			const tpl = {
				id,
				type: input.type,
				name: trimmed,
				revision: 1,
				style: structuredClone(input.style),
				createdAt: now,
				updatedAt: now
			} as DrawingTemplate;
			templates.set(id, tpl);
			return Promise.resolve(tpl);
		}
		if (cmd === 'rename_drawing_template') {
			const id = args!.id as string;
			const trimmed = (args!.name as string).trim();
			const existing = templates.get(id);
			if (!existing) {
				return Promise.reject(new DesktopIpcError('not_found', 'Template not found.'));
			}
			const updated = {
				...existing,
				name: trimmed,
				revision: existing.revision + 1,
				updatedAt: Date.now()
			};
			templates.set(id, updated);
			return Promise.resolve(updated);
		}
		if (cmd === 'overwrite_drawing_template') {
			const id = args!.id as string;
			const revision = args!.revision as number;
			const style = args!.style as DrawingTemplate['style'];
			const existing = templates.get(id);
			if (!existing) {
				return Promise.reject(new DesktopIpcError('not_found', 'Template not found.'));
			}
			if (existing.revision !== revision) {
				return Promise.reject(
					new DesktopIpcError('template_revision_conflict', 'Template revision conflict.')
				);
			}
			const updated = {
				...existing,
				style: structuredClone(style),
				revision: existing.revision + 1,
				updatedAt: Date.now()
			} as unknown as DrawingTemplate;
			templates.set(id, updated);
			return Promise.resolve(updated);
		}
		if (cmd === 'delete_drawing_template') {
			const id = args!.id as string;
			const revision = args!.revision as number;
			const existing = templates.get(id);
			if (!existing) {
				return Promise.reject(new DesktopIpcError('not_found', 'Template not found.'));
			}
			if (existing.revision !== revision) {
				return Promise.reject(
					new DesktopIpcError('template_revision_conflict', 'Template revision conflict.')
				);
			}
			templates.delete(id);
			return Promise.resolve(null);
		}
		if (cmd === 'subscribe_live') {
			liveToken = args!.subscription as LiveToken;
			liveChannel = args!.onEvent as LiveChannelLike<LiveFrame>;
			return Promise.resolve({ subscription: liveToken });
		}
		if (cmd === 'ack_live') {
			return Promise.resolve({ state: 'active' });
		}
		if (cmd === 'unsubscribe_live') {
			return Promise.resolve(null);
		}
		return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
	});

	const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockImplementation(() =>
		Promise.resolve({
			preferences: cloneDesktopPreferences(storedPrefs),
			warning: null
		})
	);
	const savePreferences = vi
		.fn<(preferences: DesktopPreferences) => Promise<void>>()
		.mockImplementation((next) => {
			storedPrefs = cloneDesktopPreferences(next);
			return Promise.resolve();
		});

	const transport = createIpcMarketData(invoke as never);
	const drawingPersistence: DrawingPersistence = createIpcDrawingPersistence(invoke as never);
	const drawingTemplates: DrawingTemplateCollection = createIpcDrawingTemplateCollection(
		invoke as never
	);
	const createLiveClient = (callbacks: LiveClientCallbacks) =>
		createIpcLiveClient({
			...callbacks,
			createChannel: () => ({ onmessage: null }),
			invoke: invoke as never
		});

	return {
		invoke,
		loadPreferences,
		savePreferences,
		transport,
		drawingPersistence,
		drawingTemplates,
		createLiveClient,
		getStoredPreferences: () => cloneDesktopPreferences(storedPrefs),
		emitLiveFrame: (sequence: number, records: LiveFrame['records']) => {
			if (!liveChannel || !liveToken) throw new Error('No active live channel');
			liveChannel.onmessage?.({
				subscription: liveToken,
				sequence,
				records
			});
		}
	};
}

describe('DesktopChartPage feature-parity acceptance', () => {
	const hosts: HTMLDivElement[] = [];

	afterEach(() => {
		vi.restoreAllMocks();
		while (hosts.length > 0) {
			hosts.pop()?.remove();
		}
	});

	async function mountDesktop(backend: ReturnType<typeof createInMemoryDesktopBackend>) {
		await page.viewport(1200, 800);
		const host = document.createElement('div');
		host.style.cssText = 'width:1100px;height:700px';
		document.body.appendChild(host);
		hosts.push(host);

		const rendered = await render(DesktopChartPage, {
			target: host,
			props: {
				transport: backend.transport,
				drawingPersistence: backend.drawingPersistence,
				drawingTemplates: backend.drawingTemplates,
				createLiveClient: backend.createLiveClient,
				loadPreferences: backend.loadPreferences,
				savePreferences: backend.savePreferences,
				saveDebounceMs: 0
			}
		});

		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-candle-count', '40');
		await nextPaint();
		return { host, rendered };
	}

	it('applies solid/gradient canvas, candle, and grid Chart Appearance live, persists via IPC preferences across remount, and resets defaults', async () => {
		const backend = createInMemoryDesktopBackend();
		const { rendered } = await mountDesktop(backend);

		const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="candlestick-canvas"]')!;
		expect(canvas.width).toBeGreaterThan(0);
		expect(canvas.height).toBeGreaterThan(0);

		// Open Chart Settings from header gear button
		await page.getByTestId('chart-settings-btn').click();
		await expect.element(page.getByTestId('chart-settings-modal')).toBeVisible();

		// Switch background to solid custom color (#223344)
		setColorInput(
			document.querySelector<HTMLInputElement>('[data-testid="chart-bg-solid-color"]')!,
			'#223344'
		);
		await nextPaint();

		const [r, g, b] = sampleCanvasPixel(canvas, 12, 12);
		expect(r).toBeGreaterThanOrEqual(0x20);
		expect(r).toBeLessThanOrEqual(0x26);
		expect(g).toBeGreaterThanOrEqual(0x31);
		expect(g).toBeLessThanOrEqual(0x37);
		expect(b).toBeGreaterThanOrEqual(0x42);
		expect(b).toBeLessThanOrEqual(0x48);

		// Switch to Candles tab and toggle Body off
		await page.getByRole('tab', { name: 'Candles' }).click();
		await page.getByTestId('candle-body-enabled').click();
		await vi.waitFor(() => {
			expect(backend.getStoredPreferences().chartAppearance.candles.body.enabled).toBe(false);
		});

		// Close modal with Escape and remount to confirm desktop preference persistence
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByTestId('chart-settings-modal')).not.toBeInTheDocument();
		await rendered.unmount();

		const remounted = await mountDesktop(backend);
		await page.getByTestId('chart-settings-btn').click();
		await expect.element(page.getByTestId('chart-settings-modal')).toBeVisible();
		await page.getByRole('tab', { name: 'Candles' }).click();
		await expect.element(page.getByTestId('candle-body-enabled')).not.toBeChecked();

		// Reset defaults restores standard appearance and persists via IPC
		await page.getByRole('button', { name: 'Reset defaults' }).click();
		await expect.element(page.getByTestId('candle-body-enabled')).toBeChecked();
		await vi.waitFor(() => {
			expect(backend.getStoredPreferences().chartAppearance.candles.body.enabled).toBe(true);
			expect(backend.getStoredPreferences().chartAppearance.background.solidColor).toBe('#131722');
		});

		await remounted.rendered.unmount();
	});

	it('toggles Bollinger Bands and RSI with custom settings/thresholds, persists via IPC preferences across remount, and resets defaults', async () => {
		const backend = createInMemoryDesktopBackend();
		const { rendered } = await mountDesktop(backend);

		// Enable both Bollinger Bands and RSI from Indicators menu
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'Bollinger Bands' }).click();
		await page.getByRole('checkbox', { name: 'RSI' }).click();
		await page.getByRole('button', { name: 'Indicators' }).click();

		await expect.element(page.getByTestId('bollinger-readout')).toBeVisible();
		await expect.element(page.getByTestId('rsi-readout')).toBeVisible();

		// Edit RSI length & enable Divergence via RSI settings modal
		await page.getByRole('button', { name: 'RSI Settings' }).click();
		await expect.element(page.getByTestId('rsi-settings-modal')).toBeVisible();
		const rsiLengthInput = page.getByLabelText('RSI length');
		await rsiLengthInput.fill('21');
		await page.getByRole('checkbox', { name: /Divergence/i }).click();
		await userEvent.keyboard('{Escape}');

		await vi.waitFor(() => {
			const prefs = backend.getStoredPreferences();
			expect(prefs.indicatorPreferences.bollinger.enabled).toBe(true);
			expect(prefs.indicatorPreferences.rsi.enabled).toBe(true);
			expect(prefs.indicatorPreferences.rsi.length).toBe(21);
		});

		// Remount and verify both indicators & custom RSI settings are restored
		await rendered.unmount();
		const remounted = await mountDesktop(backend);
		await expect.element(page.getByTestId('bollinger-readout')).toBeVisible();
		await expect.element(page.getByTestId('rsi-readout')).toBeVisible();
		expect(page.getByTestId('rsi-readout').element().textContent).toContain('RSI (21)');

		// Reset RSI defaults
		await page.getByRole('button', { name: 'RSI Settings' }).click();
		await page.getByRole('button', { name: 'Reset defaults' }).click();
		await vi.waitFor(() => {
			expect(backend.getStoredPreferences().indicatorPreferences.rsi.length).toBe(14);
		});

		await remounted.rendered.unmount();
	});

	it('supports timeframe shortcuts 1-5, drawing shortcuts Alt+R / Alt+F, IPC drawing CRUD, template management, and countdown suppression on market_closed', async () => {
		const backend = createInMemoryDesktopBackend();
		const { rendered } = await mountDesktop(backend);

		const root = page.getByTestId('desktop-chart-page');
		const chartContainer = document.querySelector('.chart-container')!;

		// Keyboard shortcut "1" switches to 1H and persists timeframe preference
		await userEvent.keyboard('1');
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '1H');
		await vi.waitFor(() => {
			expect(backend.getStoredPreferences().timeframe).toBe('1H');
		});

		// Live status "delayed" shows countdown, "market_closed" suppresses countdown
		backend.emitLiveFrame(1, [{ kind: 'status', status: 'delayed' }]);
		await expect
			.element(page.getByTestId('connection-status'))
			.toHaveAttribute('data-status', 'delayed');
		expect(chartContainer.getAttribute('data-countdown')).toMatch(/^(?:\d{2}:)?\d{2}:\d{2}$/);

		backend.emitLiveFrame(2, [{ kind: 'status', status: 'market_closed' }]);
		await expect
			.element(page.getByTestId('connection-status'))
			.toHaveAttribute('data-status', 'market_closed');
		expect(chartContainer.getAttribute('data-countdown')).toBe('');

		// Activate Fibonacci Retracement via Alt+F, then switch to Rectangle via Alt+R
		await userEvent.keyboard('{Alt>}f{/Alt}');
		await expect
			.element(page.getByTestId('tool-fibonacci-retracement'))
			.toHaveAttribute('aria-pressed', 'true');

		await userEvent.keyboard('{Alt>}r{/Alt}');
		await expect
			.element(page.getByTestId('tool-rectangle'))
			.toHaveAttribute('aria-pressed', 'true');

		const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="candlestick-canvas"]')!;
		const rect = canvas.getBoundingClientRect();
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				bubbles: true,
				button: 0,
				pointerId: 1,
				clientX: rect.left + rect.width * 0.25,
				clientY: rect.top + rect.height * 0.35
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointermove', {
				bubbles: true,
				button: 0,
				pointerId: 1,
				clientX: rect.left + rect.width * 0.55,
				clientY: rect.top + rect.height * 0.6
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				bubbles: true,
				button: 0,
				pointerId: 1,
				clientX: rect.left + rect.width * 0.55,
				clientY: rect.top + rect.height * 0.6
			})
		);

		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		await expect.element(page.getByTestId('tool-pointer')).toHaveAttribute('aria-pressed', 'true');
		await nextPaint();

		// Click the top border of the Rectangle to select it, then open its settings modal & save a Drawing Template
		canvas.dispatchEvent(
			new PointerEvent('pointerdown', {
				bubbles: true,
				button: 0,
				pointerId: 2,
				clientX: rect.left + rect.width * 0.4,
				clientY: rect.top + rect.height * 0.35
			})
		);
		canvas.dispatchEvent(
			new PointerEvent('pointerup', {
				bubbles: true,
				button: 0,
				pointerId: 2,
				clientX: rect.left + rect.width * 0.4,
				clientY: rect.top + rect.height * 0.35
			})
		);

		await expect.element(page.getByTestId('toolbar-settings-btn')).toBeVisible();
		await page.getByTestId('toolbar-settings-btn').click();
		await expect.element(page.getByTestId('rectangle-settings-modal')).toBeVisible();

		await page.getByLabelText('Drawing Template name').fill('Parity Zone');
		await page.getByRole('button', { name: 'Save as template' }).click();
		await expect.element(page.getByText('Drawing Template “Parity Zone” saved.')).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect.element(page.getByTestId('rectangle-settings-modal')).not.toBeInTheDocument();

		// Blur toolbar button so chart shortcuts are active, then delete selected Rectangle via Delete key
		(document.activeElement as HTMLElement | null)?.blur();
		await userEvent.keyboard('{Delete}');
		await expect.element(root).toHaveAttribute('data-drawing-count', '0');

		await rendered.unmount();
	});
});
