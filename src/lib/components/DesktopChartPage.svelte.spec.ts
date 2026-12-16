import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { describe, expect, it, vi } from 'vitest';
import type { DrawingPersistence } from '#lib/drawings/editing.ts';
import { createIpcLiveClient } from '#lib/ipc/live.ts';
import { createIpcMarketData } from '#lib/ipc/market.ts';
import { DesktopIpcError } from '#lib/ipc/startup.ts';
import type { LiveChannelLike, LiveFrame, LiveToken } from '#lib/ipc/types.ts';
import type { LiveClientCallbacks } from '#lib/live/client.ts';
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
