import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it, vi } from 'vitest';
import type { DrawingPersistence } from '#lib/drawings/editing.ts';
import { createIpcDrawingPersistence } from '#lib/ipc/drawings.ts';
import { createIpcLiveClient } from '#lib/ipc/live.ts';
import { createIpcMarketData } from '#lib/ipc/market.ts';
import { DesktopIpcError } from '#lib/ipc/startup.ts';
import type { LiveChannelLike, LiveFrame, LiveToken } from '#lib/ipc/types.ts';
import type { LiveClientCallbacks } from '#lib/live/client.ts';
import {
	DEFAULT_FIBONACCI_RETRACEMENT_STYLE,
	DEFAULT_RAY_STYLE,
	DEFAULT_RECTANGLE_STYLE,
	type Drawing
} from '#lib/types/drawings.ts';
import type { Candle, Instrument, Timeframe } from '#lib/types/market.ts';
import DesktopChartPage from './DesktopChartPage.svelte';

const BTC_CANDLES: Candle[] = [
	{
		openTime: 1704067200,
		open: 42000,
		high: 43200,
		low: 41800,
		close: 42900,
		volume: 1200,
		isClosed: true
	},
	{
		openTime: 1704153600,
		open: 42900,
		high: 44100,
		low: 42500,
		close: 43800,
		volume: 950,
		isClosed: false
	}
];

const ETH_CANDLES: Candle[] = [
	{
		openTime: 1704067200,
		open: 2200,
		high: 2350,
		low: 2180,
		close: 2310,
		volume: 5400,
		isClosed: true
	}
];

const CATALOG: Instrument[] = [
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
	}
];

function createSpyDrawingPersistence(): {
	persistence: DrawingPersistence;
	loadSpy: ReturnType<typeof vi.fn>;
} {
	const loadSpy = vi.fn().mockResolvedValue([]);
	const persistence: DrawingPersistence = {
		load: loadSpy,
		create: vi.fn().mockRejectedValue(new Error('not enabled')),
		update: vi.fn().mockRejectedValue(new Error('not enabled')),
		delete: vi.fn().mockRejectedValue(new Error('not enabled'))
	};
	return { persistence, loadSpy };
}

function createMockLiveClient(callbacks: LiveClientCallbacks) {
	return createIpcLiveClient({
		...callbacks,
		createChannel: () => ({ onmessage: null }),
		invoke: (cmd, args) => {
			if (cmd === 'subscribe_live') {
				return Promise.resolve({ subscription: args!.subscription }) as never;
			}
			if (cmd === 'ack_live') return Promise.resolve({ state: 'active' }) as never;
			if (cmd === 'unsubscribe_live') return Promise.resolve(null) as never;
			return Promise.reject(new Error(`Unexpected live IPC command: ${cmd}`));
		}
	});
}

describe('DesktopChartPage (mocked Rust IPC)', () => {
	it('loads initial BTC/USD 1D candles via IPC, switches timeframe and instrument, and coordinates drawings independently', async () => {
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				const timeframe = (
					typeof args?.timeframe === 'string' ? args.timeframe : '1D'
				) as Timeframe;
				return Promise.resolve({
					instrument,
					timeframe,
					candles: instrument === 'KRAKEN:ETH/USD' ? ETH_CANDLES : BTC_CANDLES,
					stale: false
				});
			}
			if (cmd === 'list_instruments') {
				return Promise.resolve({
					instruments: CATALOG,
					stale: false,
					syncedAt: 1704153600000,
					providers: {
						kraken: { available: true },
						alpaca: {
							available: false,
							reason: 'Configure Alpaca in settings to enable US Stocks'
						}
					}
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence, loadSpy } = createSpyDrawingPersistence();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					createChannel: () => ({ onmessage: null }),
					invoke: (cmd, args) => {
						if (cmd === 'subscribe_live') {
							return Promise.resolve({ subscription: args!.subscription }) as never;
						}
						if (cmd === 'ack_live') return Promise.resolve({ state: 'active' }) as never;
						if (cmd === 'unsubscribe_live') return Promise.resolve(null) as never;
						return Promise.reject(new Error(`Unexpected live IPC command: ${cmd}`));
					}
				})
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '1D');
		await expect.element(root).toHaveAttribute('data-candle-count', '2');
		expect(loadSpy).toHaveBeenCalledWith('KRAKEN:BTC/USD');

		// Switch timeframe to 1M
		await page.getByRole('button', { name: '1M', exact: true }).click();
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '1M');
		expect(invoke).toHaveBeenCalledWith('load_candles', {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1M'
		});

		// Open InstrumentSwitcher (lazy list_instruments IPC) and switch to ETH/USD
		await page.getByTestId('instrument-switcher-trigger').click();
		await expect.element(page.getByText('ETH/USD')).toBeVisible();
		expect(invoke).toHaveBeenCalledWith('list_instruments', {});

		await page.getByText('ETH/USD').click();
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD');
		await expect.element(root).toHaveAttribute('data-candle-count', '1');
		expect(loadSpy).toHaveBeenCalledWith('KRAKEN:ETH/USD');
	});

	it('renders error panel on cold IPC failure and recovers on Retry', async () => {
		let attempts = 0;
		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'load_candles') {
				attempts += 1;
				if (attempts === 1) {
					return Promise.reject(
						new DesktopIpcError('provider_failure', 'Kraken OHLC request failed with HTTP 503')
					);
				}
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence } = createSpyDrawingPersistence();
		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					createChannel: () => ({ onmessage: null }),
					invoke: (cmd, args) => {
						if (cmd === 'subscribe_live') {
							return Promise.resolve({ subscription: args!.subscription }) as never;
						}
						if (cmd === 'ack_live') return Promise.resolve({ state: 'active' }) as never;
						if (cmd === 'unsubscribe_live') return Promise.resolve(null) as never;
						return Promise.reject(new Error(`Unexpected live IPC command: ${cmd}`));
					}
				})
		});

		await expect.element(page.getByTestId('market-error-panel')).toBeVisible();
		await expect.element(page.getByText('Kraken OHLC request failed with HTTP 503')).toBeVisible();

		await page.getByRole('button', { name: 'Retry' }).click();
		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-candle-count', '2');
	});

	it('loads Drawings independently of Candles via IPC, preserves them across Timeframes, and isolates per Instrument', async () => {
		const btcDrawings: Drawing[] = [
			{
				id: 'btc-rect',
				instrument: 'KRAKEN:BTC/USD',
				type: 'rectangle',
				points: [
					{ time: 1704067200, price: 42000 },
					{ time: 1704153600, price: 43500 }
				],
				style: { ...DEFAULT_RECTANGLE_STYLE },
				createdAt: 1704153600000,
				updatedAt: 1704153600000
			},
			{
				id: 'btc-ray',
				instrument: 'KRAKEN:BTC/USD',
				type: 'ray',
				points: [
					{ time: 1704067200, price: 42100 },
					{ time: 1704153600, price: 43900 }
				],
				style: { ...DEFAULT_RAY_STYLE },
				createdAt: 1704153601000,
				updatedAt: 1704153601000
			},
			{
				id: 'btc-fib',
				instrument: 'KRAKEN:BTC/USD',
				type: 'fibonacci_retracement',
				points: [
					{ time: 1704067200, price: 41800 },
					{ time: 1704153600, price: 44100 }
				],
				style: { ...DEFAULT_FIBONACCI_RETRACEMENT_STYLE },
				createdAt: 1704153602000,
				updatedAt: 1704153602000
			}
		];

		let resolveBtcDrawings!: (value: unknown) => void;
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				const timeframe = (
					typeof args?.timeframe === 'string' ? args.timeframe : '1D'
				) as Timeframe;
				return Promise.resolve({
					instrument,
					timeframe,
					candles: instrument === 'KRAKEN:ETH/USD' ? ETH_CANDLES : BTC_CANDLES,
					stale: false
				});
			}
			if (cmd === 'list_instruments') {
				return Promise.resolve({
					instruments: CATALOG,
					stale: false,
					syncedAt: 1704153600000
				});
			}
			if (cmd === 'list_drawings') {
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				if (instrument === 'KRAKEN:BTC/USD') {
					return new Promise((resolve) => {
						resolveBtcDrawings = resolve;
					});
				}
				return Promise.resolve({ instrument, drawings: [] });
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createIpcDrawingPersistence(invoke as never),
			createLiveClient: createMockLiveClient
		});

		const root = page.getByTestId('desktop-chart-page');
		// Candles complete immediately even while Drawings are still pending
		await expect.element(root).toHaveAttribute('data-candle-count', '2');
		await expect.element(root).toHaveAttribute('data-drawing-count', '0');

		// Now Drawings resolve independently
		resolveBtcDrawings({ instrument: 'KRAKEN:BTC/USD', drawings: btcDrawings });
		await expect.element(root).toHaveAttribute('data-drawing-count', '3');

		// Switching Timeframe preserves all 3 BTC Drawings
		await page.getByRole('button', { name: '1W', exact: true }).click();
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '1W');
		await expect.element(root).toHaveAttribute('data-drawing-count', '3');

		// Switching Instrument isolates ETH/USD (0 drawings)
		await page.getByTestId('instrument-switcher-trigger').click();
		await page.getByText('ETH/USD').click();
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD');
		await expect.element(root).toHaveAttribute('data-drawing-count', '0');
	});

	it('surfaces visible Drawing load error and recovers on Retry without blocking Candles', async () => {
		let drawingAttempts = 0;
		const btcDrawing: Drawing = {
			id: 'btc-rect',
			instrument: 'KRAKEN:BTC/USD',
			type: 'rectangle',
			points: [
				{ time: 1704067200, price: 42000 },
				{ time: 1704153600, price: 43500 }
			],
			style: { ...DEFAULT_RECTANGLE_STYLE },
			createdAt: 1704153600000,
			updatedAt: 1704153600000
		};

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			if (cmd === 'list_drawings') {
				drawingAttempts += 1;
				if (drawingAttempts === 1) {
					return Promise.reject(
						new DesktopIpcError('storage_failure', 'Local storage operation failed.')
					);
				}
				return Promise.resolve({
					instrument: typeof args?.instrument === 'string' ? args.instrument : 'KRAKEN:BTC/USD',
					drawings: [btcDrawing]
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createIpcDrawingPersistence(invoke as never),
			createLiveClient: createMockLiveClient
		});

		const root = page.getByTestId('desktop-chart-page');
		// Candles still loaded cleanly despite Drawing load error
		await expect.element(root).toHaveAttribute('data-candle-count', '2');
		await expect.element(page.getByTestId('drawing-load-error')).toBeVisible();
		await expect
			.element(page.getByText('Unable to load Drawings: Local storage operation failed.'))
			.toBeVisible();

		// Retry reloads Drawings and clears error banner
		await page.getByTestId('drawing-load-retry').click();
		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		await expect.element(page.getByTestId('drawing-load-error')).not.toBeInTheDocument();
	});

	it('shows actionable Configure Alpaca to continue state for an unavailable Stock while Kraken remains usable', async () => {
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				if (instrument === 'NASDAQ:AAPL') {
					return Promise.reject(
						new DesktopIpcError(
							'provider_unavailable',
							'No data provider available for instrument "NASDAQ:AAPL".'
						)
					);
				}
				return Promise.resolve({
					instrument,
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const providerSettings = {
			getConfiguration: vi.fn().mockResolvedValue({
				alpaca: { configured: false, feed: 'delayed_sip' as const, paper: true }
			}),
			testConfiguration: vi.fn().mockResolvedValue({ valid: true as const }),
			applyConfiguration: vi.fn().mockResolvedValue({
				alpaca: { configured: true, feed: 'delayed_sip' as const, paper: true }
			}),
			clearCredentials: vi.fn().mockResolvedValue({
				alpaca: { configured: false, feed: 'delayed_sip' as const, paper: true }
			})
		};

		const { persistence } = createSpyDrawingPersistence();
		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			providerSettings,
			createLiveClient: createMockLiveClient,
			initialInstrument: 'NASDAQ:AAPL'
		});

		await expect.element(page.getByTestId('configure-alpaca-to-continue-btn')).toBeVisible();
		await page.getByTestId('configure-alpaca-to-continue-btn').click();
		await expect.element(page.getByTestId('provider-settings-modal')).toBeVisible();

		await page.getByTestId('provider-settings-close-btn').click();
		await expect.element(page.getByTestId('provider-settings-modal')).not.toBeInTheDocument();

		// Switch back to Kraken BTC/USD — Kraken remains usable
		await page.getByTestId('switch-to-kraken-btn').click();
		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-candle-count', '2');
	});

	it('searches and selects US Stocks alongside Kraken Pairs across all Timeframes and reflects stale fallback', async () => {
		const AAPL_CANDLES: Candle[] = [
			{
				openTime: 1714572000,
				open: 181.5,
				high: 184.2,
				low: 180.1,
				close: 183.75,
				volume: 4250000,
				isClosed: true
			}
		];
		const MULTI_CATALOG: Instrument[] = [
			...CATALOG,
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
			},
			{
				id: 'NYSE:BRK.B',
				provider: 'alpaca',
				assetClass: 'us_equity',
				exchange: 'NYSE',
				symbol: 'BRK.B',
				displayName: 'Berkshire Hathaway Inc.',
				base: null,
				quote: null,
				wireSymbol: 'BRK.B',
				priceDecimals: 2,
				volumeDecimals: 0
			}
		];

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				const timeframe = (
					typeof args?.timeframe === 'string' ? args.timeframe : '1D'
				) as Timeframe;
				if (instrument === 'NASDAQ:AAPL') {
					return Promise.resolve({
						instrument,
						timeframe,
						candles: AAPL_CANDLES,
						stale: timeframe === '1W',
						error:
							timeframe === '1W'
								? 'Alpaca bars rate limit exceeded (HTTP 429). Please retry shortly.'
								: undefined
					});
				}
				return Promise.resolve({
					instrument,
					timeframe,
					candles: BTC_CANDLES,
					stale: false
				});
			}
			if (cmd === 'list_instruments') {
				return Promise.resolve({
					instruments: MULTI_CATALOG,
					stale: false,
					syncedAt: 1714572000000,
					providers: {
						kraken: { available: true },
						alpaca: { available: true }
					}
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence, loadSpy } = createSpyDrawingPersistence();
		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

		// Open InstrumentSwitcher, switch to US Stocks tab, search "Apple", select NASDAQ:AAPL
		await page.getByTestId('instrument-switcher-trigger').click();
		await page.getByTestId('market-tab-us_equity').click();
		await page.getByTestId('instrument-search-input').fill('Apple');
		await expect.element(page.getByText('Apple Inc.')).toBeVisible();
		await page.getByText('Apple Inc.').click();

		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL');
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '1D');
		await expect.element(root).toHaveAttribute('data-candle-count', '1');
		await expect.element(root).toHaveAttribute('data-stale', 'false');
		expect(loadSpy).toHaveBeenCalledWith('NASDAQ:AAPL');

		// Browse all Stock Timeframes: 1H, 4H, 1W (stale fallback), 1M
		for (const tf of ['1H', '4H', '1W', '1M'] as const) {
			await page.getByRole('button', { name: tf, exact: true }).click();
			await expect.element(root).toHaveAttribute('data-loaded-timeframe', tf);
			await expect.element(root).toHaveAttribute('data-stale', tf === '1W' ? 'true' : 'false');
			expect(invoke).toHaveBeenCalledWith('load_candles', {
				instrument: 'NASDAQ:AAPL',
				timeframe: tf
			});
		}
	});

	it('renders deterministic live status and Forming Candle updates over acknowledged IPC', async () => {
		const ackedSequences: number[] = [];
		let liveChannel: LiveChannelLike<LiveFrame> | null = null;
		let liveToken: LiveToken | null = null;
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			if (cmd === 'subscribe_live') {
				liveToken = args!.subscription as LiveToken;
				liveChannel = args!.onEvent as LiveChannelLike<LiveFrame>;
				return Promise.resolve({ subscription: liveToken });
			}
			if (cmd === 'ack_live') {
				ackedSequences.push(args!.sequence as number);
				return Promise.resolve({ state: 'active' });
			}
			if (cmd === 'unsubscribe_live') {
				return Promise.resolve(null);
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence } = createSpyDrawingPersistence();
		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					createChannel: () => ({ onmessage: null }),
					invoke: invoke as never
				})
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-candle-count', '2');

		// Emit deterministic live frame over the subscribed IPC Channel after initial history loads.
		expect(liveChannel).not.toBeNull();
		expect(liveToken).not.toBeNull();
		liveChannel!.onmessage?.({
			subscription: liveToken!,
			sequence: 1,
			records: [
				{ kind: 'status', status: 'live' },
				{
					kind: 'ohlc',
					update: {
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						volumeMode: 'total',
						openTime: 1704240000,
						open: 43800,
						high: 44500,
						low: 43600,
						close: 44250,
						volume: 300
					}
				}
			]
		});

		await expect.element(root).toHaveAttribute('data-candle-count', '3');
		await expect.element(page.getByText('Live')).toBeVisible();
		expect(ackedSequences).toContain(1);
	});
});
