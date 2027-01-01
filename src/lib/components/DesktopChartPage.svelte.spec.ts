import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it, vi } from 'vitest';
import type { DrawingPersistence } from '#lib/drawings/editing.ts';
import { createIpcDrawingPersistence } from '#lib/ipc/client.ts';
import { createIpcLiveClient as realCreateIpcLiveClient } from '#lib/ipc/live.ts';
import { createIpcMarketData } from '#lib/ipc/client.ts';
import { DesktopIpcError } from '#lib/ipc/client.ts';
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
		invoke: (cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'subscribe_live') {
				return Promise.resolve({ subscription: args!.subscription }) as never;
			}
			if (cmd === 'ack_live') return Promise.resolve({ state: 'active' }) as never;
			if (cmd === 'unsubscribe_live') return Promise.resolve(null);
			return Promise.reject(new Error(`Unexpected live IPC command: ${cmd}`));
		}
	});
}

function createDefaultPrefsMocks() {
	const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
		preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
		warning: null
	});
	const savePreferences = vi
		.fn<(preferences: DesktopPreferences) => Promise<void>>()
		.mockResolvedValue();
	return { loadPreferences, savePreferences };
}

describe('DesktopChartPage (mocked Electron IPC)', () => {
	it('loads initial BTC/USD 1D candles via IPC, switches timeframe and instrument, and persists selections', async () => {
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
		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '1D');
		await expect.element(root).toHaveAttribute('data-candle-count', '2');
		expect(loadSpy).toHaveBeenCalledWith('KRAKEN:BTC/USD');
		expect(savePreferences).not.toHaveBeenCalled();

		// Switch timeframe to 1M
		await page.getByRole('button', { name: '1M', exact: true }).click();
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '1M');
		expect(invoke).toHaveBeenCalledWith('load_candles', {
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1M'
		});
		await vi.waitFor(() => {
			expect(savePreferences).toHaveBeenCalledWith(
				expect.objectContaining({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1M'
				})
			);
		});

		// Open InstrumentSwitcher (lazy list_instruments IPC) and switch to ETH/USD
		await page.getByTestId('instrument-switcher-trigger').click();
		await expect.element(page.getByText('ETH/USD')).toBeVisible();
		expect(invoke).toHaveBeenCalledWith('list_instruments', { provider: 'kraken' });

		await page.getByText('ETH/USD').click();
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD');
		await expect.element(root).toHaveAttribute('data-candle-count', '1');
		expect(loadSpy).toHaveBeenCalledWith('KRAKEN:ETH/USD');
		await vi.waitFor(() => {
			expect(savePreferences).toHaveBeenLastCalledWith(
				expect.objectContaining({
					instrument: 'KRAKEN:ETH/USD',
					timeframe: '1M'
				})
			);
		});
	});

	it('restores preferences before chart display and applies instrument, timeframe, indicators, timezone, and price scale without saving on load', async () => {
		let resolvePrefs!: (value: LoadPreferencesResult) => void;
		const loadPreferences = vi.fn(
			() =>
				new Promise<LoadPreferencesResult>((resolve) => {
					resolvePrefs = resolve;
				})
		);
		const savePreferences = vi
			.fn<(preferences: DesktopPreferences) => Promise<void>>()
			.mockResolvedValue();

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				const timeframe = (
					typeof args?.timeframe === 'string' ? args.timeframe : '1D'
				) as Timeframe;
				return Promise.resolve({
					instrument,
					timeframe,
					candles: ETH_CANDLES,
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence, loadSpy } = createSpyDrawingPersistence();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
		});

		// Chart is gated until preferences finish loading; no candle or drawing fetches yet
		await expect.element(page.getByTestId('desktop-preferences-loading')).toBeVisible();
		expect(invoke).not.toHaveBeenCalled();
		expect(loadSpy).not.toHaveBeenCalled();

		const restored = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
		restored.instrument = 'KRAKEN:ETH/USD';
		restored.timeframe = '4H';
		restored.timezone = 'utc';
		restored.rsiPaneHeight = 0.35;
		restored.priceScale = { autoFit: false, mode: 'log' };
		restored.indicatorPreferences.rsi.enabled = true;
		restored.indicatorPreferences.rsi.length = 21;
		restored.indicatorPreferences.bollinger.enabled = true;
		restored.indicatorPreferences.bollinger.length = 25;

		resolvePrefs({ preferences: restored, warning: null });

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD');
		await expect.element(root).toHaveAttribute('data-loaded-timeframe', '4H');
		expect(invoke).toHaveBeenCalledWith('load_candles', {
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '4H'
		});
		expect(loadSpy).toHaveBeenCalledWith('KRAKEN:ETH/USD');

		// Restored timezone, RSI pane, Bollinger readout, and price scale controls are active
		await expect.element(page.getByTestId('tz-utc')).toHaveAttribute('aria-pressed', 'true');
		await expect.element(page.getByTestId('rsi-readout')).toBeVisible();
		expect(page.getByTestId('rsi-readout').element().textContent).toContain('RSI (21)');
		await expect.element(page.getByTestId('bollinger-readout')).toBeVisible();
		expect(page.getByTestId('bollinger-readout').element().textContent).toContain(
			'Bollinger Bands (25, 2)'
		);
		await expect.element(page.getByTestId('toggle-log')).toHaveAttribute('aria-pressed', 'true');
		await expect.element(page.getByTestId('toggle-auto')).toHaveAttribute('aria-pressed', 'false');

		// No dialog restored open, no drawing tool active, no initial save triggered
		await expect
			.element(page.getByTestId('settings-btn'))
			.toHaveAttribute('aria-expanded', 'false');
		await expect.element(page.getByTestId('provider-settings-btn')).not.toBeInTheDocument();
		expect(savePreferences).not.toHaveBeenCalled();
	});

	it('offers Retry without Alpaca setup for a failed Pair while Stocks are disabled', async () => {
		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();
		loadPreferences.mockResolvedValue({
			preferences: { ...DEFAULT_DESKTOP_PREFERENCES, instrument: 'OTHER:BTC/USD' },
			warning: null
		});
		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'list_instruments')
				return Promise.resolve({
					instruments: [],
					stale: false,
					providers: { alpaca: { available: false } }
				});
			return Promise.reject(new DesktopIpcError('provider_unavailable', 'Pair unavailable'));
		});
		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createSpyDrawingPersistence().persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences
		});
		await expect.element(page.getByTestId('market-error-panel')).toBeVisible();
		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-selected-instrument', 'OTHER:BTC/USD');
		await expect.element(page.getByRole('button', { name: 'Retry' })).toBeVisible();
		expect(page.getByTestId('configure-alpaca-to-continue-btn').query()).toBeNull();
	});

	it('keeps an unavailable remembered instrument selected with Retry, Switch Instrument, and Configure Provider controls', async () => {
		const restored = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
		restored.instrument = 'NASDAQ:AAPL';
		restored.timeframe = '1D';

		const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: restored,
			warning: null
		});
		const savePreferences = vi
			.fn<(preferences: DesktopPreferences) => Promise<void>>()
			.mockResolvedValue();
		const onOpenProviderSettings = vi.fn();

		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'load_candles') {
				return Promise.reject(
					new DesktopIpcError(
						'provider_unavailable',
						'No data provider available for instrument "NASDAQ:AAPL".'
					)
				);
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

		const { persistence } = createSpyDrawingPersistence();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			onOpenProviderSettings,
			saveDebounceMs: 0
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(page.getByTestId('market-error-panel')).toBeVisible();
		// Never silently switches away from NASDAQ:AAPL
		await expect.element(root).toHaveAttribute('data-selected-instrument', 'NASDAQ:AAPL');
		await expect.element(page.getByTestId('instrument-switcher-trigger')).toBeVisible();
		expect(page.getByTestId('instrument-switcher-trigger').element().textContent).toContain(
			'NASDAQ:AAPL'
		);
		expect(savePreferences).not.toHaveBeenCalled();

		// Actionable controls: Configure Alpaca to continue, Retry, Switch Instrument
		const configureBtn = page.getByTestId('configure-alpaca-to-continue-btn');
		await expect.element(configureBtn).toBeVisible();
		await configureBtn.click();
		expect(onOpenProviderSettings).toHaveBeenCalledTimes(1);

		await page.getByRole('button', { name: 'Switch Instrument' }).click();
		await expect.element(page.getByText('BTC/USD')).toBeVisible();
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
		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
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
				locked: false,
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
				locked: false,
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
				locked: false,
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

		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createIpcDrawingPersistence(invoke as never),
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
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
			locked: false,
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

		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createIpcDrawingPersistence(invoke as never),
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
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
				okxRegion: 'global' as const,
				alpaca: { configured: false, feed: 'delayed_sip' as const, paper: true }
			}),
			testConfiguration: vi.fn().mockResolvedValue({ valid: true as const }),
			applyConfiguration: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: true, feed: 'delayed_sip' as const, paper: true }
			}),
			setOkxRegion: vi.fn(),
			clearCredentials: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: false, feed: 'delayed_sip' as const, paper: true }
			})
		};

		const restored = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
		restored.instrument = 'NASDAQ:AAPL';
		const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: restored,
			warning: null
		});
		const savePreferences = vi
			.fn<(preferences: DesktopPreferences) => Promise<void>>()
			.mockResolvedValue();

		const { persistence } = createSpyDrawingPersistence();
		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			providerSettings,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
		});

		await expect.element(page.getByTestId('configure-alpaca-to-continue-btn')).toBeVisible();
		await page.getByTestId('configure-alpaca-to-continue-btn').click();
		await expect.element(page.getByTestId('settings-modal')).toBeVisible();
		await expect
			.element(page.getByRole('tab', { name: 'Data Providers', exact: true }))
			.toHaveAttribute('aria-selected', 'true');

		await page.getByTestId('settings-close-btn').click();
		await expect.element(page.getByTestId('settings-modal')).not.toBeInTheDocument();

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
			createLiveClient: createMockLiveClient,
			...createDefaultPrefsMocks(),
			saveDebounceMs: 0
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
				liveChannel = testChannel;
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
		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();
		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0,
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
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

	it('retains in-memory settings on save failure, shows persistent Retry warning, and recovers when Retry succeeds', async () => {
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: typeof args?.instrument === 'string' ? args.instrument : 'KRAKEN:BTC/USD',
					timeframe: (typeof args?.timeframe === 'string' ? args.timeframe : '1D') as Timeframe,
					candles: BTC_CANDLES,
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence } = createSpyDrawingPersistence();
		const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
			warning: null
		});
		const savePreferences = vi
			.fn<(preferences: DesktopPreferences) => Promise<void>>()
			.mockRejectedValueOnce(
				new DesktopIpcError('storage_failure', 'Preferences could not be saved.')
			)
			.mockResolvedValueOnce();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
		});

		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-candle-count', '2');

		// Change timezone to UTC -> triggers save failure
		await page.getByTestId('tz-utc').click();

		await expect.element(page.getByTestId('preferences-save-error')).toBeVisible();
		expect(page.getByTestId('preferences-save-error').element().textContent).toContain(
			'Preferences could not be saved.'
		);
		// In-memory setting is retained
		await expect.element(page.getByTestId('tz-utc')).toHaveAttribute('aria-pressed', 'true');

		// Retry succeeds and clears the warning
		await page.getByTestId('preferences-save-retry').click();
		await expect.element(page.getByTestId('preferences-save-error')).not.toBeInTheDocument();
		expect(savePreferences).toHaveBeenCalledTimes(2);
		expect(savePreferences).toHaveBeenLastCalledWith(expect.objectContaining({ timezone: 'utc' }));
	});

	it('surfaces load-time preference warning without overwriting the file until the user explicitly saves', async () => {
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: typeof args?.instrument === 'string' ? args.instrument : 'KRAKEN:BTC/USD',
					timeframe: (typeof args?.timeframe === 'string' ? args.timeframe : '1D') as Timeframe,
					candles: BTC_CANDLES,
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence } = createSpyDrawingPersistence();
		const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES),
			warning:
				'Saved preferences file is malformed. Using default settings; the existing file was preserved.'
		});
		const savePreferences = vi
			.fn<(preferences: DesktopPreferences) => Promise<void>>()
			.mockResolvedValue();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
		});

		await expect.element(page.getByTestId('preferences-load-warning')).toBeVisible();
		expect(page.getByTestId('preferences-load-warning').element().textContent).toContain(
			'Saved preferences file is malformed.'
		);
		// Chart is still usable with defaults and file has not been overwritten
		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');
		expect(savePreferences).not.toHaveBeenCalled();

		// Explicit user recovery replaces the file and clears the warning
		await page.getByRole('button', { name: 'Save current settings' }).click();
		await expect.element(page.getByTestId('preferences-load-warning')).not.toBeInTheDocument();
		expect(savePreferences).toHaveBeenCalledTimes(1);
	});

	it('persists indicator toggles, chart appearance, and price scale mode changes via save_preferences', async () => {
		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: typeof args?.instrument === 'string' ? args.instrument : 'KRAKEN:BTC/USD',
					timeframe: (typeof args?.timeframe === 'string' ? args.timeframe : '1D') as Timeframe,
					candles: BTC_CANDLES,
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const { persistence } = createSpyDrawingPersistence();
		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			createLiveClient: createMockLiveClient,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0
		});

		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-candle-count', '2');

		// Toggle Log price scale
		await page.getByTestId('toggle-log').click();
		await vi.waitFor(() => {
			expect(savePreferences).toHaveBeenLastCalledWith(
				expect.objectContaining({
					priceScale: expect.objectContaining({ mode: 'log' })
				})
			);
		});

		// Enable RSI from Indicators menu
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByRole('checkbox', { name: 'RSI' }).click();
		await vi.waitFor(() => {
			expect(savePreferences).toHaveBeenLastCalledWith(
				expect.objectContaining({
					indicatorPreferences: expect.objectContaining({
						rsi: expect.objectContaining({ enabled: true })
					})
				})
			);
		});

		// Close Indicators menu, then open Settings and change background mode to gradient
		await page.getByRole('button', { name: 'Indicators' }).click();
		await page.getByTestId('settings-btn').click();
		await expect.element(page.getByTestId('settings-modal')).toBeVisible();
		await page.getByTestId('chart-bg-mode-gradient').click();
		await vi.waitFor(() => {
			expect(savePreferences).toHaveBeenLastCalledWith(
				expect.objectContaining({
					chartAppearance: expect.objectContaining({
						background: expect.objectContaining({ mode: 'gradient' })
					})
				})
			);
		});
	});

	it('recovers history on online/resume, ignores visibilitychange alone, preserves Drawings, and offers stale Retry', async () => {
		const subscribes: { token: LiveToken; channel: LiveChannelLike<LiveFrame> }[] = [];
		const unsubscribes: LiveToken[] = [];
		let loadCall = 0;

		const gapFilledCandles = [
			...BTC_CANDLES,
			{
				openTime: 1704240000,
				open: 43800,
				high: 44600,
				low: 43500,
				close: 44500,
				volume: 210,
				isClosed: false
			}
		];

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				loadCall += 1;
				if (loadCall === 1) {
					return Promise.resolve({
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						candles: BTC_CANDLES,
						stale: false
					});
				}
				if (loadCall === 2) {
					return Promise.resolve({
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						candles: gapFilledCandles,
						stale: false
					});
				}
				if (loadCall === 3) {
					return Promise.resolve({
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						candles: gapFilledCandles,
						stale: true,
						error: 'upstream temporarily unavailable'
					});
				}
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: gapFilledCandles,
					stale: false
				});
			}
			if (cmd === 'subscribe_live') {
				const token = args!.subscription as LiveToken;
				const channel = testChannel;
				subscribes.push({ token, channel });
				return Promise.resolve({ subscription: token });
			}
			if (cmd === 'ack_live') {
				return Promise.resolve({ state: 'active' });
			}
			if (cmd === 'unsubscribe_live') {
				unsubscribes.push(args!.subscription as LiveToken);
				return Promise.resolve(null);
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const seededDrawing = {
			id: 'drawing-keep-1',
			instrument: 'KRAKEN:BTC/USD',
			type: 'ray' as const,
			points: [
				{ time: 1704067200, price: 42500 },
				{ time: 1704153600, price: 43500 }
			],
			style: { ...DEFAULT_RAY_STYLE },
			createdAt: 1000,
			updatedAt: 1000
		};
		const { persistence, loadSpy } = createSpyDrawingPersistence();
		loadSpy.mockResolvedValue([seededDrawing]);
		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0,
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					invoke: invoke as never
				})
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-candle-count', '2');
		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		expect(subscribes).toHaveLength(1);

		subscribes[0].channel.onmessage?.({
			subscription: subscribes[0].token,
			sequence: 1,
			records: [{ kind: 'status', status: 'live' }]
		});
		await expect.element(page.getByText('Live')).toBeVisible();

		// Minimization/visibilitychange alone must NOT trigger a history refresh or unsubscribe.
		document.dispatchEvent(new Event('visibilitychange'));
		await new Promise((r) => setTimeout(r, 20));
		expect(loadCall).toBe(1);
		expect(subscribes).toHaveLength(1);
		expect(unsubscribes).toHaveLength(0);

		// Network restoration triggers history repair and resumes with a fresh token while preserving Drawings.
		window.dispatchEvent(new Event('online'));
		await expect.element(root).toHaveAttribute('data-candle-count', '3');
		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		await vi.waitFor(() => {
			expect(subscribes).toHaveLength(2);
		});
		expect(unsubscribes).toContainEqual(subscribes[0].token);
		expect(subscribes[1].token.id).not.toBe(subscribes[0].token.id);

		// Resume returning a stale fallback displays candles, preserves Drawings, refuses live resume, and exposes Retry.
		document.dispatchEvent(new Event('resume'));
		await expect.element(page.getByTestId('market-stale-retry')).toBeVisible();
		await expect.element(root).toHaveAttribute('data-candle-count', '3');
		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		expect(subscribes).toHaveLength(2);

		// Clicking Retry recovers non-stale baseline, hides Retry, and resumes with a fresh token.
		await page.getByTestId('market-stale-retry').click();
		await expect.element(page.getByTestId('market-stale-retry')).not.toBeInTheDocument();
		await vi.waitFor(() => {
			expect(subscribes).toHaveLength(3);
		});
	});

	it('reconnects selected Stock on Alpaca apply, retains cached Candles/Drawings with Configure action on clear, and preserves Kraken activity', async () => {
		await page.viewport(1280, 900);
		const subscribes: Array<{
			token: LiveToken;
			instrument: string;
			channel: { onmessage: ((frame: LiveFrame) => void) | null };
		}> = [];
		const unsubscribes: LiveToken[] = [];
		let aaplLoadCalls = 0;
		let btcLoadCalls = 0;
		let listInstrumentCalls = 0;

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				if (instrument === 'NASDAQ:AAPL') {
					aaplLoadCalls += 1;
					const close = aaplLoadCalls === 1 ? 182 : 195;
					return Promise.resolve({
						instrument: 'NASDAQ:AAPL',
						timeframe: '1D',
						candles: [
							{
								openTime: 1704067200,
								open: 180,
								high: close + 2,
								low: 178,
								close,
								volume: 1000,
								isClosed: true
							}
						],
						stale: false
					});
				}
				btcLoadCalls += 1;
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			if (cmd === 'list_instruments') {
				listInstrumentCalls += 1;
				return Promise.resolve({
					instruments: [],
					stale: false,
					syncedAt: 1000,
					providers: {
						kraken: { available: true },
						alpaca: { available: true }
					}
				});
			}
			if (cmd === 'subscribe_live') {
				const token = args!.subscription as LiveToken;
				const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
				const channel = testChannel;
				subscribes.push({ token, instrument, channel });
				return Promise.resolve({ subscription: token });
			}
			if (cmd === 'ack_live') {
				return Promise.resolve({ state: 'active' });
			}
			if (cmd === 'unsubscribe_live') {
				unsubscribes.push(args!.subscription as LiveToken);
				return Promise.resolve(null);
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const providerSettings = {
			getConfiguration: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: true, feed: 'delayed_sip' as const, paper: true }
			}),
			testConfiguration: vi.fn().mockResolvedValue({ valid: true as const }),
			applyConfiguration: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: true, feed: 'iex' as const, paper: true }
			}),
			setOkxRegion: vi.fn(),
			clearCredentials: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: false, feed: 'iex' as const, paper: true }
			})
		};

		const aaplDrawing = {
			id: 'drawing-aapl-1',
			instrument: 'NASDAQ:AAPL',
			type: 'ray' as const,
			points: [
				{ time: 1704067200, price: 180 },
				{ time: 1704153600, price: 185 }
			],
			style: { ...DEFAULT_RAY_STYLE },
			createdAt: 1000,
			updatedAt: 1000
		};
		const { persistence, loadSpy } = createSpyDrawingPersistence();
		loadSpy.mockResolvedValue([aaplDrawing]);

		const restored = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
		restored.instrument = 'NASDAQ:AAPL';
		const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: restored,
			warning: null
		});
		const savePreferences = vi
			.fn<(preferences: DesktopPreferences) => Promise<void>>()
			.mockResolvedValue();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			providerSettings,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0,
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					invoke: invoke as never
				})
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL');
		await expect.element(root).toHaveAttribute('data-latest-close', '182');
		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		expect(subscribes).toHaveLength(1);

		// Open Settings -> Data Providers and switch feed delayed_sip -> iex
		await page.getByTestId('settings-btn').click();
		await page.getByRole('tab', { name: 'Data Providers', exact: true }).click();
		await page.getByTestId('alpaca-feed-iex').click();
		await page.getByTestId('provider-save-btn').click();

		// Old live token disconnected, candles reloaded (195), fresh live token subscribed, Drawings preserved
		await expect.element(root).toHaveAttribute('data-latest-close', '195');
		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		await vi.waitFor(() => {
			expect(subscribes).toHaveLength(2);
		});
		expect(unsubscribes).toContainEqual(subscribes[0].token);
		expect(subscribes[1].token.id).not.toBe(subscribes[0].token.id);
		expect(listInstrumentCalls).toBeGreaterThanOrEqual(1);

		// Clear credentials -> disconnects live, retains cached Candles (195) & Drawings (1), shows Configure Alpaca to continue
		await page.getByTestId('provider-clear-btn').click();
		await page.getByTestId('provider-clear-confirm-btn').click();
		await page.getByTestId('settings-close-btn').click();

		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL');
		await expect.element(root).toHaveAttribute('data-candle-count', '1');
		await expect.element(root).toHaveAttribute('data-latest-close', '195');
		await expect.element(root).toHaveAttribute('data-drawing-count', '1');
		await expect.element(root).toHaveAttribute('data-stale', 'true');
		await expect.element(page.getByTestId('configure-alpaca-to-continue-btn')).toBeVisible();
		await page.getByTestId('configure-alpaca-to-continue-btn').click();
		await expect.element(page.getByTestId('settings-modal')).toBeVisible();
		await expect
			.element(page.getByRole('tab', { name: 'Data Providers', exact: true }))
			.toHaveAttribute('aria-selected', 'true');
		await page.getByTestId('settings-close-btn').click();
		expect(unsubscribes).toContainEqual(subscribes[1].token);
		expect(btcLoadCalls).toBe(0);
	});

	it.each(['KRAKEN:BTC/USD', 'OTHER:BTC/USD'])(
		'preserves the live session and Drawings for %s when Alpaca settings are applied or cleared',
		async (pair) => {
			await page.viewport(1280, 900);
			const subscribes: Array<{ token: LiveToken; instrument: string }> = [];
			const unsubscribes: LiveToken[] = [];
			let btcLoadCalls = 0;

			const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
				if (cmd === 'load_candles') {
					btcLoadCalls += 1;
					return Promise.resolve({
						instrument: pair,
						timeframe: '1D',
						candles: BTC_CANDLES,
						stale: false
					});
				}
				if (cmd === 'list_instruments') {
					return Promise.resolve({
						instruments: [],
						stale: false,
						syncedAt: 1000,
						providers: {
							kraken: { available: true },
							alpaca: { available: true }
						}
					});
				}
				if (cmd === 'subscribe_live') {
					const token = args!.subscription as LiveToken;
					const instrument = typeof args?.instrument === 'string' ? args.instrument : '';
					subscribes.push({ token, instrument });
					return Promise.resolve({ subscription: token });
				}
				if (cmd === 'ack_live') return Promise.resolve({ state: 'active' });
				if (cmd === 'unsubscribe_live') {
					unsubscribes.push(args!.subscription as LiveToken);
					return Promise.resolve(null);
				}
				return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
			});

			const providerSettings = {
				getConfiguration: vi.fn().mockResolvedValue({
					okxRegion: 'global' as const,
					alpaca: { configured: true, feed: 'delayed_sip' as const, paper: true }
				}),
				testConfiguration: vi.fn().mockResolvedValue({ valid: true as const }),
				applyConfiguration: vi.fn().mockResolvedValue({
					okxRegion: 'global' as const,
					alpaca: { configured: true, feed: 'iex' as const, paper: true }
				}),
				setOkxRegion: vi.fn(),
				clearCredentials: vi.fn().mockResolvedValue({
					okxRegion: 'global' as const,
					alpaca: { configured: false, feed: 'iex' as const, paper: true }
				})
			};

			const { persistence, loadSpy } = createSpyDrawingPersistence();
			loadSpy.mockResolvedValue([
				{
					id: 'drawing-btc-1',
					instrument: pair,
					type: 'ray' as const,
					points: [
						{ time: 1704067200, price: 42500 },
						{ time: 1704153600, price: 43500 }
					],
					style: { ...DEFAULT_RAY_STYLE },
					createdAt: 1000,
					updatedAt: 1000
				}
			]);
			const { loadPreferences, savePreferences } = createDefaultPrefsMocks();
			loadPreferences.mockResolvedValue({
				preferences: { ...DEFAULT_DESKTOP_PREFERENCES, instrument: pair },
				warning: null
			});

			await render(DesktopChartPage, {
				transport: createIpcMarketData(invoke as never),
				drawingPersistence: persistence,
				providerSettings,
				loadPreferences,
				savePreferences,
				saveDebounceMs: 0,
				createLiveClient: (callbacks: LiveClientCallbacks) =>
					createIpcLiveClient({
						...callbacks,
						invoke: invoke as never
					})
			});

			const root = page.getByTestId('desktop-chart-page');
			await expect.element(root).toHaveAttribute('data-loaded-instrument', pair);
			await expect.element(root).toHaveAttribute('data-drawing-count', '1');
			expect(subscribes).toHaveLength(1);
			expect(btcLoadCalls).toBe(1);

			await page.getByTestId('settings-btn').click();
			await page.getByRole('tab', { name: 'Data Providers', exact: true }).click();
			await page.getByTestId('alpaca-feed-iex').click();
			await page.getByTestId('provider-save-btn').click();
			await page.getByTestId('provider-clear-btn').click();
			await page.getByTestId('provider-clear-confirm-btn').click();
			await page.getByTestId('settings-close-btn').click();

			await expect.element(root).toHaveAttribute('data-loaded-instrument', pair);
			expect(subscribes).toHaveLength(1);
			expect(unsubscribes).toHaveLength(0);
			expect(btcLoadCalls).toBe(1);
			await expect.element(root).toHaveAttribute('data-drawing-count', '1');
			await expect.element(root).toHaveAttribute('data-stale', 'false');
		}
	);

	it('intercepts close, flushes debounced preferences immediately, calls prepareShutdown, releases live subscription, and destroys window', async () => {
		await page.viewport(1280, 900);
		let triggerClose: (() => void) | null = null;
		const destroyWindow = vi.fn().mockResolvedValue(undefined);
		const unsubscribes: LiveToken[] = [];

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
				return Promise.resolve({ subscription: args?.subscription });
			}
			if (cmd === 'ack_live') {
				return Promise.resolve({ state: 'active' });
			}
			if (cmd === 'unsubscribe_live') {
				unsubscribes.push(args?.subscription as LiveToken);
				return Promise.resolve(null);
			}
			return Promise.resolve(null);
		});

		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();
		const prepareShutdown = vi.fn().mockResolvedValue({ state: 'ready' });

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createSpyDrawingPersistence().persistence,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 10_000,
			prepareShutdown,
			windowCloseBridge: {
				listenCloseRequested: (handler) => {
					triggerClose = handler;
					return Promise.resolve(() => {});
				},
				destroyWindow
			},
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					invoke: invoke as never
				})
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

		// Make a preference change (debounced for 10s) and select a drawing tool (unfinished gesture)
		await page.getByTestId('tz-utc').click();
		await page.getByTestId('tool-rectangle').click();
		expect(savePreferences).not.toHaveBeenCalled();

		// Trigger OS close: debounced preference is flushed immediately, unfinished tool is discarded,
		// prepareShutdown runs, live subscription is released, and window is destroyed.
		expect(triggerClose).not.toBeNull();
		triggerClose!();

		await vi.waitFor(() => {
			expect(destroyWindow).toHaveBeenCalledTimes(1);
		});
		expect(savePreferences).toHaveBeenCalledTimes(1);
		expect(savePreferences).toHaveBeenCalledWith(expect.objectContaining({ timezone: 'utc' }));
		expect(prepareShutdown).toHaveBeenCalledTimes(1);
		expect(unsubscribes).toHaveLength(1);
	});

	it('keeps window open on timeout/failure with Retry, Cancel Close, and Quit Anyway without replaying mutations', async () => {
		await page.viewport(1280, 900);
		let triggerClose: (() => void) | null = null;
		const destroyWindow = vi.fn().mockResolvedValue(undefined);

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'subscribe_live') return Promise.resolve({ subscription: args!.subscription });
			if (cmd === 'ack_live') return Promise.resolve({ state: 'active' });
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			return Promise.resolve(null);
		});

		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();
		let prepareCall = 0;
		const prepareShutdown = vi.fn().mockImplementation(() => {
			prepareCall += 1;
			if (prepareCall === 1) {
				return Promise.resolve({
					state: 'blocked',
					reason: 'timeout',
					message: 'Pending writes did not finish within five seconds.'
				});
			}
			if (prepareCall === 2) {
				return Promise.resolve({
					state: 'blocked',
					reason: 'write_failure',
					message: 'Local storage write failed.'
				});
			}
			return Promise.resolve({ state: 'ready' });
		});

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createSpyDrawingPersistence().persistence,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0,
			prepareShutdown,
			windowCloseBridge: {
				listenCloseRequested: (handler) => {
					triggerClose = handler;
					return Promise.resolve(() => {});
				},
				destroyWindow
			},
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					invoke: invoke as never
				})
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

		// 1. Trigger close -> blocked by timeout; window stays open with Retry, Cancel Close, Quit Anyway
		triggerClose!();
		const dialog = page.getByTestId('close-guard-dialog');
		await expect.element(dialog).toBeVisible();
		await expect.element(dialog).toHaveAttribute('data-shutdown-phase', 'blocked');
		await expect.element(dialog).toHaveAttribute('data-shutdown-reason', 'timeout');
		await expect.element(page.getByTestId('close-guard-retry')).toBeVisible();
		await expect.element(page.getByTestId('close-guard-cancel')).toBeVisible();
		await expect.element(page.getByTestId('close-guard-quit-anyway')).toBeVisible();
		expect(destroyWindow).not.toHaveBeenCalled();

		// 2. Click Retry -> observes write_failure
		await page.getByTestId('close-guard-retry').click();
		await expect.element(dialog).toHaveAttribute('data-shutdown-reason', 'write_failure');
		await expect
			.element(page.getByTestId('close-guard-message'))
			.toHaveTextContent('Local storage write failed.');
		expect(destroyWindow).not.toHaveBeenCalled();

		// 3. Click Cancel Close -> dialog closes and window remains active
		await page.getByTestId('close-guard-cancel').click();
		await expect.element(dialog).not.toBeInTheDocument();
		expect(destroyWindow).not.toHaveBeenCalled();

		// 4. Trigger close again -> prepareShutdown returns ready -> window destroys
		triggerClose!();
		await vi.waitFor(() => {
			expect(destroyWindow).toHaveBeenCalledTimes(1);
		});
		expect(prepareShutdown).toHaveBeenCalledTimes(3);
	});

	it('Quit Anyway destroys the window immediately even when a write is blocked', async () => {
		await page.viewport(1280, 900);
		let triggerClose: (() => void) | null = null;
		const destroyWindow = vi.fn().mockResolvedValue(undefined);

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'subscribe_live') return Promise.resolve({ subscription: args!.subscription });
			if (cmd === 'ack_live') return Promise.resolve({ state: 'active' });
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			return Promise.resolve(null);
		});

		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();
		const prepareShutdown = vi.fn().mockResolvedValue({
			state: 'blocked',
			reason: 'write_failure',
			message: 'Disk full.'
		});

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: createSpyDrawingPersistence().persistence,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0,
			prepareShutdown,
			windowCloseBridge: {
				listenCloseRequested: (handler) => {
					triggerClose = handler;
					return Promise.resolve(() => {});
				},
				destroyWindow
			},
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					invoke: invoke as never
				})
		});

		const root = page.getByTestId('desktop-chart-page');
		await expect.element(root).toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD');

		triggerClose!();
		await expect.element(page.getByTestId('close-guard-dialog')).toBeVisible();
		expect(destroyWindow).not.toHaveBeenCalled();

		await page.getByTestId('close-guard-quit-anyway').click();
		await vi.waitFor(() => {
			expect(destroyWindow).toHaveBeenCalledTimes(1);
		});
	});

	it('unifies Settings into one header gear button with grouped sidebar navigation, scoped Reset defaults, Night Drive isolation, lazy Data Providers loading, draft preservation, and deep-linking', async () => {
		await page.viewport(1280, 900);
		const invoke = vi.fn((cmd: string) => {
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				});
			}
			if (cmd === 'list_instruments') {
				return Promise.resolve({
					instruments: CATALOG,
					stale: false,
					syncedAt: 1000,
					providers: {
						kraken: { available: true },
						alpaca: {
							available: false,
							reason: 'Configure Alpaca in Provider Settings to enable US Stocks'
						}
					}
				});
			}
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const getConfiguration = vi.fn().mockResolvedValue({
			okxRegion: 'global' as const,
			alpaca: { configured: false, feed: 'delayed_sip' as const, paper: true }
		});
		const providerSettings = {
			getConfiguration,
			testConfiguration: vi.fn().mockResolvedValue({ valid: true as const }),
			applyConfiguration: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: true, feed: 'delayed_sip' as const, paper: true }
			}),
			setOkxRegion: vi.fn(),
			clearCredentials: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: false, feed: 'delayed_sip' as const, paper: true }
			})
		};

		const { persistence } = createSpyDrawingPersistence();
		const { loadPreferences, savePreferences } = createDefaultPrefsMocks();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			providerSettings,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0,
			createLiveClient: createMockLiveClient
		});

		// Single Settings gear button, no standalone Alpaca header button
		await expect.element(page.getByTestId('provider-settings-btn')).not.toBeInTheDocument();
		const settingsBtn = page.getByTestId('settings-btn');
		await expect.element(settingsBtn).toHaveAttribute('aria-label', 'Settings');
		await expect.element(settingsBtn).toHaveAttribute('title', 'Settings');

		// Opening via header button defaults to Canvas and does NOT eagerly load provider settings
		await settingsBtn.click();
		await expect.element(page.getByTestId('settings-modal')).toBeVisible();
		await expect
			.element(page.getByRole('heading', { name: 'Settings', exact: true }))
			.toBeVisible();
		const canvasTab = page.getByRole('tab', { name: 'Canvas', exact: true });
		const candlesTab = page.getByRole('tab', { name: 'Candles', exact: true });
		const skinTab = page.getByRole('tab', { name: 'App Skin', exact: true });
		const providersTab = page.getByRole('tab', { name: 'Data Providers', exact: true });

		await expect.element(canvasTab).toHaveAttribute('aria-selected', 'true');
		await expect.element(page.getByText('Appearance', { exact: true })).toBeVisible();
		await expect.element(page.getByText('Market Data', { exact: true })).toBeVisible();
		await expect
			.element(page.getByRole('button', { name: 'Reset defaults', exact: true }))
			.toBeVisible();
		expect(getConfiguration).not.toHaveBeenCalled();

		// Keyboard navigation across grouped sidebar: ArrowDown, End, Home, ArrowUp
		(canvasTab.element() as HTMLButtonElement).focus();
		canvasTab
			.element()
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
		await expect.element(candlesTab).toHaveAttribute('aria-selected', 'true');
		await expect
			.element(page.getByRole('button', { name: 'Reset defaults', exact: true }))
			.toBeVisible();

		candlesTab.element().dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
		await expect.element(providersTab).toHaveAttribute('aria-selected', 'true');
		await expect
			.element(page.getByRole('button', { name: 'Reset defaults', exact: true }))
			.not.toBeInTheDocument();
		await expect.element(page.getByTestId('kraken-provider-row')).toBeVisible();
		expect(getConfiguration).toHaveBeenCalledTimes(1);

		// Type unsaved Alpaca draft and trigger test feedback, switch to App Skin and Canvas, then back to Data Providers:
		// draft and feedback are preserved and getConfiguration is NOT called again
		await page.getByTestId('alpaca-key-id-input').fill('PK_UNSAVED_DRAFT');
		await page.getByTestId('alpaca-secret-key-input').fill('SK_UNSAVED_DRAFT');
		await page.getByTestId('alpaca-mode-live').click();
		await page.getByTestId('provider-test-btn').click();
		await expect
			.element(page.getByTestId('provider-settings-feedback'))
			.toHaveAttribute('data-feedback-kind', 'success');

		providersTab
			.element()
			.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
		await expect.element(skinTab).toHaveAttribute('aria-selected', 'true');
		await expect
			.element(page.getByRole('button', { name: 'Reset defaults', exact: true }))
			.not.toBeInTheDocument();

		// Enable Night Drive: disables Canvas, Candles, and Reset defaults, but leaves Data Providers editable
		await page.getByRole('checkbox', { name: 'Night Drive', exact: true }).click();
		skinTab.element().dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
		await expect.element(canvasTab).toHaveAttribute('aria-selected', 'true');
		await expect
			.element(page.getByRole('button', { name: 'Reset defaults', exact: true }))
			.toBeDisabled();
		await expect.element(page.getByTestId('chart-bg-solid-color')).toBeDisabled();

		await providersTab.click();
		expect(getConfiguration).toHaveBeenCalledTimes(1);
		await expect.element(page.getByTestId('alpaca-key-id-input')).toBeEnabled();
		await expect.element(page.getByTestId('alpaca-key-id-input')).toHaveValue('PK_UNSAVED_DRAFT');
		await expect
			.element(page.getByTestId('alpaca-mode-live'))
			.toHaveAttribute('aria-pressed', 'true');
		await expect
			.element(page.getByTestId('provider-settings-feedback'))
			.toHaveAttribute('data-feedback-kind', 'success');

		// Closing dialog discards unsaved Alpaca draft; reopening via gear button starts on Canvas again
		await page.getByRole('button', { name: 'Done', exact: true }).click();
		await expect.element(page.getByTestId('settings-modal')).not.toBeInTheDocument();

		// Deep-link from Instrument Switcher -> US Stocks unavailable -> Configure opens directly on Data Providers
		await page.getByTestId('instrument-switcher-trigger').click();
		await page.getByRole('button', { name: 'Configure', exact: true }).click();
		await expect.element(page.getByTestId('settings-modal')).toBeVisible();
		await expect.element(providersTab).toHaveAttribute('aria-selected', 'true');
		await expect.element(page.getByTestId('alpaca-key-id-input')).toHaveValue('');
		expect(getConfiguration).toHaveBeenCalledTimes(2);
	});

	it('allows non-blocking Settings close during in-flight Alpaca apply and still refreshes instruments and reconnects when it settles', async () => {
		await page.viewport(1280, 900);
		let resolveApply!: (value: {
			okxRegion: 'global';
			alpaca: { configured: boolean; feed: 'iex'; paper: boolean };
		}) => void;
		let listInstrumentCalls = 0;
		const subscribes: LiveToken[] = [];

		const invoke = vi.fn((cmd: string, args?: Record<string, unknown>) => {
			if (cmd === 'load_candles') {
				return Promise.resolve({
					instrument: 'NASDAQ:AAPL',
					timeframe: '1D',
					candles: [
						{
							openTime: 1704067200,
							open: 180,
							high: 185,
							low: 179,
							close: 184,
							volume: 1000,
							isClosed: true
						}
					],
					stale: false
				});
			}
			if (cmd === 'list_instruments') {
				listInstrumentCalls += 1;
				return Promise.resolve({
					instruments: CATALOG,
					stale: false,
					syncedAt: 1000,
					providers: { kraken: { available: true }, alpaca: { available: true } }
				});
			}
			if (cmd === 'subscribe_live') {
				const token = args!.subscription as LiveToken;
				subscribes.push(token);
				return Promise.resolve({ subscription: token });
			}
			if (cmd === 'ack_live') return Promise.resolve({ state: 'active' });
			if (cmd === 'unsubscribe_live') return Promise.resolve(null);
			return Promise.reject(new Error(`Unexpected IPC command: ${cmd}`));
		});

		const providerSettings = {
			getConfiguration: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: true, feed: 'delayed_sip' as const, paper: true }
			}),
			testConfiguration: vi.fn().mockResolvedValue({ valid: true as const }),
			applyConfiguration: vi.fn(
				() =>
					new Promise<{
						okxRegion: 'global';
						alpaca: { configured: boolean; feed: 'iex'; paper: boolean };
					}>((resolve) => {
						resolveApply = resolve;
					})
			),
			setOkxRegion: vi.fn(),
			clearCredentials: vi.fn().mockResolvedValue({
				okxRegion: 'global' as const,
				alpaca: { configured: false, feed: 'delayed_sip' as const, paper: true }
			})
		};

		const restored = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
		restored.instrument = 'NASDAQ:AAPL';
		const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
			preferences: restored,
			warning: null
		});
		const savePreferences = vi
			.fn<(preferences: DesktopPreferences) => Promise<void>>()
			.mockResolvedValue();
		const { persistence } = createSpyDrawingPersistence();

		await render(DesktopChartPage, {
			transport: createIpcMarketData(invoke as never),
			drawingPersistence: persistence,
			providerSettings,
			loadPreferences,
			savePreferences,
			saveDebounceMs: 0,
			createLiveClient: (callbacks: LiveClientCallbacks) =>
				createIpcLiveClient({
					...callbacks,
					invoke: invoke as never
				})
		});

		await expect
			.element(page.getByTestId('desktop-chart-page'))
			.toHaveAttribute('data-loaded-instrument', 'NASDAQ:AAPL');
		expect(subscribes).toHaveLength(1);

		await page.getByTestId('settings-btn').click();
		await page.getByRole('tab', { name: 'Data Providers', exact: true }).click();
		await page.getByTestId('alpaca-feed-iex').click();
		await page.getByTestId('provider-save-btn').click();

		// Close immediately while applyConfiguration is still in flight
		await page.getByTestId('settings-close-btn').click();
		await expect.element(page.getByTestId('settings-modal')).not.toBeInTheDocument();

		// Settle the write in the background -> workspace still refreshes instruments & reconnects
		const callsBefore = listInstrumentCalls;
		resolveApply({
			okxRegion: 'global' as const,
			alpaca: { configured: true, feed: 'iex', paper: true }
		});
		await vi.waitFor(() => {
			expect(listInstrumentCalls).toBeGreaterThan(callsBefore);
			expect(subscribes).toHaveLength(2);
		});
	});
});

let testChannel: { onmessage: ((frame: LiveFrame) => void) | null } = { onmessage: null };
function createIpcLiveClient(options: Parameters<typeof realCreateIpcLiveClient>[0]) {
	return realCreateIpcLiveClient({
		...options,
		onFrame: (handler) => {
			const channel = { onmessage: handler as ((frame: LiveFrame) => void) | null };
			testChannel = channel;
			return () => {
				channel.onmessage = null;
			};
		}
	});
}

it('blocks workspace on fatal storage failure and recovers via Retry', async () => {
	const { loadPreferences, savePreferences } = createDefaultPrefsMocks();
	loadPreferences.mockRejectedValueOnce(
		new DesktopIpcError('storage_failure', 'Cannot open local storage.')
	);
	const { persistence } = createSpyDrawingPersistence();
	await render(DesktopChartPage, {
		loadPreferences,
		savePreferences,
		drawingPersistence: persistence,
		createLiveClient: createMockLiveClient,
		transport: {
			loadCandles: () =>
				Promise.resolve({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: BTC_CANDLES,
					stale: false
				}),
			listInstruments: () => Promise.resolve({ instruments: CATALOG, stale: false, syncedAt: null })
		}
	});
	await expect
		.element(page.getByTestId('desktop-boot-error-code'))
		.toHaveTextContent('storage_failure');
	await expect.element(page.getByTestId('desktop-chart-page')).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Retry', exact: true }).click();
	await expect.element(page.getByTestId('desktop-chart-page')).toBeVisible();
	expect(loadPreferences).toHaveBeenCalledTimes(2);
});

it('restores a persisted Chart Expression without substituting an unavailable OKX constituent and offers OKX Region switching', async () => {
	const restored = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
	restored.instrument = '2 * OKX:BTC/USDT';
	restored.timeframe = '4H';
	const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
		preferences: restored,
		warning: null
	});
	const savePreferences = vi
		.fn<(preferences: DesktopPreferences) => Promise<void>>()
		.mockResolvedValue();
	const { persistence } = createSpyDrawingPersistence();
	const loadCandles = vi.fn().mockImplementation(({ instrument, timeframe }) => {
		if (instrument === 'KRAKEN:ETH/USD') {
			return Promise.resolve({
				instrument,
				timeframe,
				candles: ETH_CANDLES,
				stale: false
			});
		}
		return Promise.resolve({
			instrument: 'OKX:BTC/USDT',
			timeframe: '4H',
			candles: [
				{
					openTime: 1704067200,
					open: 50000,
					high: 51000,
					low: 49000,
					close: 50500,
					volume: 100,
					isClosed: true
				}
			],
			stale: true
		});
	});
	const listInstruments = vi.fn().mockImplementation((_signal: AbortSignal, provider: string) => {
		if (provider === 'okx') {
			// OKX:BTC/USDT is unavailable in the active OKX Region; Kraken still has BTC/USDT
			return Promise.resolve({
				instruments: [],
				stale: false,
				syncedAt: Date.now(),
				providers: { okx: { available: true, stale: false } }
			});
		}
		return Promise.resolve({
			instruments: CATALOG,
			stale: false,
			syncedAt: Date.now(),
			providers: { [provider]: { available: true, stale: false } }
		});
	});

	await render(DesktopChartPage, {
		loadPreferences,
		savePreferences,
		saveDebounceMs: 0,
		drawingPersistence: persistence,
		createLiveClient: createMockLiveClient,
		transport: { loadCandles, listInstruments }
	});

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect.element(chartPage).toHaveAttribute('data-selected-instrument', '2 * OKX:BTC/USDT');
	await expect.element(chartPage).toHaveAttribute('data-loaded-instrument', '2 * OKX:BTC/USDT');
	await expect.element(chartPage).toHaveAttribute('data-loaded-timeframe', '4H');
	await expect.element(chartPage).toHaveAttribute('data-latest-close', '101000');

	const unavailableBanner = page.getByTestId('pair-unavailable');
	await expect.element(unavailableBanner).toBeVisible();
	await expect
		.element(unavailableBanner)
		.toHaveTextContent('2 * OKX:BTC/USDT is unavailable. Choose another Pair Change OKX Region');
	await expect
		.element(unavailableBanner.getByRole('button', { name: 'Change OKX Region' }))
		.toBeVisible();

	// Switching back to an ordinary Instrument clears the unavailable state and persists it
	await page.getByTestId('instrument-switcher-trigger').click();
	const searchInput = page.getByTestId('instrument-search-input');
	await expect.element(searchInput).toHaveValue('2 * OKX:BTC/USDT');
	await searchInput.fill('ETH/USD');
	await page.getByTestId('instrument-option').filter({ hasText: 'ETH/USD' }).click();
	await expect.element(chartPage).toHaveAttribute('data-loaded-instrument', 'KRAKEN:ETH/USD');
	await expect.element(unavailableBanner).not.toBeInTheDocument();
	await vi.waitFor(() => {
		expect(savePreferences).toHaveBeenCalledWith(
			expect.objectContaining({
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '4H'
			})
		);
	});
});

it('shows aggregate and per-constituent feed statuses for Chart Expressions, pauses on constituent failure, and recovers on Retry (#206)', async () => {
	const restored = cloneDesktopPreferences(DEFAULT_DESKTOP_PREFERENCES);
	restored.instrument = 'KRAKEN:BTC/USD / NASDAQ:AAPL';
	restored.timeframe = '1D';
	const loadPreferences = vi.fn<() => Promise<LoadPreferencesResult>>().mockResolvedValue({
		preferences: restored,
		warning: null
	});
	const savePreferences = vi
		.fn<(preferences: DesktopPreferences) => Promise<void>>()
		.mockResolvedValue();
	const { persistence } = createSpyDrawingPersistence();

	const openTime = 1704067200;
	let btcClose = 40_000;
	let aaplClose = 200;
	const loadCandles = vi.fn().mockImplementation(({ instrument, timeframe }) => {
		if (instrument === 'KRAKEN:BTC/USD') {
			return Promise.resolve({
				instrument,
				timeframe,
				candles: [
					{
						openTime,
						open: 40_000,
						high: Math.max(41_000, btcClose),
						low: 39_000,
						close: btcClose,
						volume: 100,
						isClosed: false
					}
				],
				stale: false
			});
		}
		return Promise.resolve({
			instrument,
			timeframe,
			candles: [
				{
					openTime,
					open: 200,
					high: Math.max(210, aaplClose),
					low: 195,
					close: aaplClose,
					volume: 1_000_000,
					isClosed: false
				}
			],
			stale: false
		});
	});
	const listInstruments = vi.fn().mockResolvedValue({
		instruments: CATALOG,
		stale: false,
		syncedAt: Date.now(),
		providers: { kraken: { available: true }, alpaca: { available: true } }
	});

	const liveClients: Array<{
		callbacks: LiveClientCallbacks;
		activeInstrument: string | null;
	}> = [];
	const createLiveClient = (callbacks: LiveClientCallbacks) => {
		const entry = { callbacks, activeInstrument: null as string | null };
		liveClients.push(entry);
		return {
			connect: (instrument: string) => {
				entry.activeInstrument = instrument;
			},
			subscribe: (instrument: string) => {
				entry.activeInstrument = instrument;
			},
			disconnect: () => {
				entry.activeInstrument = null;
			},
			getStatus: () => 'reconnecting' as const
		};
	};
	const clientFor = (instrument: string) =>
		[...liveClients].reverse().find((c) => c.activeInstrument === instrument);

	await render(DesktopChartPage, {
		loadPreferences,
		savePreferences,
		saveDebounceMs: 0,
		drawingPersistence: persistence,
		createLiveClient,
		transport: { loadCandles, listInstruments }
	});

	const chartPage = page.getByTestId('desktop-chart-page');
	await expect
		.element(chartPage)
		.toHaveAttribute('data-loaded-instrument', 'KRAKEN:BTC/USD / NASDAQ:AAPL');
	await expect.element(chartPage).toHaveAttribute('data-latest-close', '200');

	const btcClient = clientFor('KRAKEN:BTC/USD')!;
	const aaplClient = clientFor('NASDAQ:AAPL')!;

	// Live + 15m delayed -> Delayed 15m visible on badge, both visible in popover, updates continue
	btcClient.callbacks.onStatusChange?.('live');
	aaplClient.callbacks.onStatusChange?.('delayed');

	const badge = page.getByTestId('connection-status');
	await expect.element(badge).toHaveAttribute('data-status', 'delayed');
	await badge.click();
	const popover = page.getByTestId('constituent-status-popover');
	await expect.element(popover).toBeVisible();
	await expect.element(popover.getByText('KRAKEN:BTC/USD')).toBeVisible();
	await expect.element(popover.getByText('Live')).toBeVisible();
	await expect.element(popover.getByText('NASDAQ:AAPL')).toBeVisible();
	await expect.element(popover.getByText('Delayed 15m')).toBeVisible();

	// Live BTC update continues while AAPL is delayed
	btcClient.callbacks.onUpdate([
		{
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			volumeMode: 'total',
			openTime,
			open: 40_000,
			high: 42_000,
			low: 39_000,
			close: 42_000,
			volume: 120,
			isClosed: false
		}
	]);
	await expect.element(chartPage).toHaveAttribute('data-latest-close', '210');

	// Market closed on AAPL is distinguished from failure
	aaplClient.callbacks.onStatusChange?.('market_closed');
	await expect.element(badge).toHaveAttribute('data-status', 'live');
	await expect.element(popover.getByText('Market Closed')).toBeVisible();

	// AAPL feed fails -> badge becomes stale, identifies AAPL, retains 210, pauses BTC updates
	aaplClient.callbacks.onStatusChange?.('stale');
	await expect.element(badge).toHaveAttribute('data-status', 'stale');
	await expect.element(chartPage).toHaveAttribute('data-stale', 'true');
	await expect.element(popover.getByText('NASDAQ:AAPL feed is unavailable')).toBeVisible();

	btcClient.callbacks.onUpdate([
		{
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			volumeMode: 'total',
			openTime,
			open: 40_000,
			high: 50_000,
			low: 39_000,
			close: 50_000,
			volume: 150,
			isClosed: false
		}
	]);
	await expect.element(chartPage).toHaveAttribute('data-latest-close', '210');

	// Retry recovers complete data -> clears stale and updates close
	btcClose = 46_000;
	aaplClose = 200;
	const callsBeforeRetry = loadCandles.mock.calls.length;
	await badge.click();
	await expect.element(popover).not.toBeInTheDocument();
	await page.getByTestId('market-stale-retry').click();
	await vi.waitFor(
		() => {
			expect(loadCandles.mock.calls.length).toBeGreaterThan(callsBeforeRetry);
		},
		{ timeout: 2000 }
	);
	await expect.element(chartPage, { timeout: 2000 }).toHaveAttribute('data-stale', 'false');
	await expect.element(chartPage, { timeout: 2000 }).toHaveAttribute('data-latest-close', '230');
});
