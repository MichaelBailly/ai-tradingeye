import { describe, expect, it, vi } from 'vitest';
import type { LiveClientCallbacks } from '#lib/live/client.ts';
import {
	createMarketDataSession,
	type MarketSelection,
	type MarketDataSeed,
	type MarketDataTransport
} from '#lib/market/session.ts';
import {
	isGapCandle,
	type Candle,
	type CandlesResponse,
	type InstrumentsResponse,
	type Timeframe
} from '#lib/types/market.ts';

const candles: Candle[] = [
	{ openTime: 1704067200, open: 100, high: 110, low: 90, close: 105, volume: 1000, isClosed: false }
];
const initial: MarketDataSeed = {
	instrument: 'KRAKEN:BTC/USD',
	timeframe: '1D',
	candles,
	stale: false,
	error: null,
	priceDecimals: 1,
	instruments: [],
	instrumentsStale: false
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function candlesPayload(
	instrument = 'KRAKEN:ETH/USD',
	timeframe: Timeframe = '4H',
	close = 200
): CandlesResponse {
	return { instrument, timeframe, candles: [{ ...candles[0], close }], stale: false };
}

function harness(
	seed: MarketDataSeed = initial,
	backfillHistory?: MarketDataTransport['backfillHistory']
) {
	const transport = {
		backfillHistory,
		loadCandles: vi.fn<MarketDataTransport['loadCandles']>(),
		listInstruments: vi
			.fn<MarketDataTransport['listInstruments']>()
			.mockResolvedValue({ instruments: [], stale: false, syncedAt: null })
	};
	let callbacks: LiveClientCallbacks;
	const live = {
		connect: vi.fn(),
		subscribe: vi.fn(),
		disconnect: vi.fn(),
		getStatus: () => 'reconnecting' as const
	};
	const createLiveClient = vi.fn((options: typeof callbacks) => {
		callbacks = options;
		return live;
	});
	const session = createMarketDataSession(seed, { transport, createLiveClient });
	let snapshot!: import('#lib/market/session.ts').MarketDataSnapshot;
	session.subscribe((value) => {
		snapshot = value;
	});
	return {
		session,
		transport,
		live,
		createLiveClient,
		get snapshot() {
			return snapshot;
		},
		get callbacks() {
			return callbacks;
		}
	};
}

describe('Market Data Session', () => {
	it('ignores an obsolete typed Candle completion even when cancellation is ignored', async () => {
		const h = harness();
		const obsolete = deferred<CandlesResponse>();
		h.transport.loadCandles
			.mockReturnValueOnce(obsolete.promise)
			.mockResolvedValueOnce(candlesPayload('KRAKEN:DOGE/USD'));
		const first = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
		await h.session.select({ instrument: 'KRAKEN:DOGE/USD', timeframe: '4H' });
		obsolete.resolve(candlesPayload('KRAKEN:ETH/USD', '1D', 300));
		await first;
		expect(h.snapshot).toMatchObject({
			loadedInstrument: 'KRAKEN:DOGE/USD',
			loadedTimeframe: '4H',
			loadingInstrument: false,
			candles: [{ ...candles[0], close: 200 }]
		});
	});

	it('preserves displayed Candles during a Timeframe load, including its loaded live updates on failure', async () => {
		const h = harness();
		h.session.start();
		const result = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(result.promise);
		const pending = h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		expect(h.snapshot).toMatchObject({
			selectedTimeframe: '4H',
			loadedTimeframe: '1D',
			candles,
			loadingInstrument: false,
			loadingTimeframe: '4H'
		});
		h.callbacks.onUpdate([
			{
				...candles[0],
				volumeMode: 'total',
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				close: 109
			}
		]);
		result.reject(new Error('offline'));
		await pending;
		expect(h.snapshot).toMatchObject({
			loadedTimeframe: '1D',
			candles: [{ ...candles[0], close: 109 }],
			error: 'offline',
			loadingTimeframe: null
		});
	});

	it('never publishes a late Candle error after disposal', async () => {
		const h = harness();
		const result = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(result.promise);
		const pending = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		h.session.dispose();
		const disposed = h.snapshot;
		result.reject(new Error('late offline'));
		await pending;
		expect(h.snapshot).toBe(disposed);
	});

	it('updates only the loaded Instrument and Timeframe while selection is pending and subscribes after loading', async () => {
		const h = harness();
		h.session.start();
		const next = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(next.promise);
		const pending = h.session.select({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '4H',
			priceDecimals: 2
		});
		h.callbacks.onUpdate([
			{
				...candles[0],
				volumeMode: 'total',
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '4H',
				close: 999
			},
			{
				...candles[0],
				volumeMode: 'total',
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '4H',
				close: 888
			},
			{
				...candles[0],
				volumeMode: 'total',
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				close: 108
			}
		]);
		expect(h.snapshot).toMatchObject({
			selectedInstrument: 'KRAKEN:ETH/USD',
			selectedTimeframe: '4H',
			loadedInstrument: 'KRAKEN:BTC/USD',
			loadedTimeframe: '1D',
			candles: [{ ...candles[0], close: 108 }]
		});
		expect(h.live.subscribe).not.toHaveBeenCalled();
		next.resolve(candlesPayload());
		await pending;
		expect(h.live.subscribe).toHaveBeenLastCalledWith('KRAKEN:ETH/USD', '4H');
		h.callbacks.onUpdate([
			{
				...candles[0],
				volumeMode: 'total',
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				close: 999
			},
			{
				...candles[0],
				volumeMode: 'total',
				instrument: 'KRAKEN:ETH/USD',
				timeframe: '4H',
				close: 210
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(210);
	});

	it('rolls daily live updates into UTC months with baseline volume and resets on loaded identity changes', async () => {
		const h = harness({ ...initial, timeframe: '1M' });
		h.session.start();
		const daily = {
			...candles[0],
			volumeMode: 'daily' as const,
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1M' as const,
			openTime: 1705276800,
			volume: 80,
			close: 108
		};
		h.callbacks.onUpdate([daily]);
		expect(h.snapshot.candles[0]).toMatchObject({ openTime: 1704067200, volume: 1000, close: 108 });
		h.callbacks.onUpdate([{ ...daily, volume: 90 }]);
		expect(h.snapshot.candles[0].volume).toBe(1010);
		h.transport.loadCandles.mockResolvedValueOnce(candlesPayload('KRAKEN:ETH/USD', '1M'));
		await h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1M' });
		h.callbacks.onUpdate([{ ...daily, instrument: 'KRAKEN:ETH/USD', volume: 500 }]);
		expect(h.snapshot.candles[0].volume).toBe(1000);
		h.callbacks.onUpdate([{ ...daily, instrument: 'KRAKEN:ETH/USD', volume: 510 }]);
		expect(h.snapshot.candles[0].volume).toBe(1010);
	});

	it('resets daily tracking when the same selection receives replacement history', async () => {
		const h = harness({ ...initial, timeframe: '1M', error: 'initial failure', stale: true });
		h.session.start();
		const daily = {
			...candles[0],
			instrument: initial.instrument,
			timeframe: '1M' as const,
			volumeMode: 'daily' as const,
			openTime: 1705276800,
			volume: 80
		};
		h.callbacks.onUpdate([daily, { ...daily, volume: 90 }]);
		expect(h.snapshot.candles[0].volume).toBe(1010);
		const result = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(result.promise);
		const pending = h.session.select({ instrument: initial.instrument, timeframe: '1M' });
		h.callbacks.onUpdate([{ ...daily, volume: 100 }]);
		expect(h.snapshot.candles[0].volume).toBe(1020);
		result.resolve({
			instrument: initial.instrument,
			timeframe: '1M',
			candles: [{ ...candles[0], volume: 2000 }],
			stale: false
		});
		await pending;
		h.callbacks.onUpdate([{ ...daily, volume: 150 }]);
		expect(h.snapshot.candles[0].volume).toBe(2000);
		h.callbacks.onUpdate([{ ...daily, volume: 160 }]);
		expect(h.snapshot.candles[0].volume).toBe(2010);
		expect(h.snapshot.error).toBeNull();
		expect(h.live.subscribe).not.toHaveBeenCalled();
	});

	it('retains daily tracking through reconnects and a failed history load that retains Candles', async () => {
		const h = harness({ ...initial, timeframe: '1M' });
		h.session.start();
		const daily = {
			...candles[0],
			instrument: initial.instrument,
			timeframe: '1M' as const,
			volumeMode: 'daily' as const,
			openTime: 1705276800,
			volume: 80
		};
		h.callbacks.onUpdate([daily, { ...daily, volume: 90 }]);
		h.callbacks.onStatusChange?.('reconnecting');
		h.callbacks.onStatusChange?.('live');
		h.callbacks.onUpdate([{ ...daily, volume: 90 }]);
		expect(h.snapshot.candles[0].volume).toBe(1010);
		h.transport.loadCandles.mockRejectedValueOnce(new Error('offline'));
		await h.session.select({ instrument: initial.instrument, timeframe: '4H' });
		h.callbacks.onUpdate([{ ...daily, volume: 100 }]);
		expect(h.snapshot).toMatchObject({ loadedTimeframe: '1M', stale: true, error: 'offline' });
		expect(h.snapshot.candles[0].volume).toBe(1020);
	});

	it('preserves historical staleness precedence over live connection status until fresh recovery', async () => {
		const h = harness({ ...initial, stale: true });
		h.session.start();
		h.callbacks.onStatusChange?.('live');
		expect(h.snapshot).toMatchObject({ connectionStatus: 'live', status: 'stale' });
		h.transport.loadCandles.mockResolvedValueOnce(candlesPayload('KRAKEN:BTC/USD'));
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		expect(h.snapshot.status).toBe('live');
		h.callbacks.onStatusChange?.('reconnecting');
		expect(h.snapshot.status).toBe('reconnecting');
	});

	it('uses late metadata for the Instrument that finishes loading after the catalog', async () => {
		const h = harness({ ...initial, priceDecimals: undefined });
		const next = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(next.promise);
		const pending = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		h.transport.listInstruments.mockResolvedValueOnce({
			instruments: [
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
					priceDecimals: 4,
					volumeDecimals: 8
				}
			],
			stale: false,
			syncedAt: 1700000000000
		});
		await h.session.ensureInstrumentsLoaded();
		next.resolve(candlesPayload());
		await pending;
		expect(h.snapshot.priceDecimals).toBe(4);
	});

	it('loads the catalog lazily, deduplicates opens, backfills precision, and keeps populated catalogs', async () => {
		const h = harness({ ...initial, priceDecimals: undefined });
		const catalog = deferred<InstrumentsResponse>();
		h.transport.listInstruments.mockReturnValueOnce(catalog.promise);
		h.session.start();
		expect(h.transport.listInstruments).not.toHaveBeenCalled();
		const pending = h.session.ensureInstrumentsLoaded();
		await h.session.ensureInstrumentsLoaded();
		expect(h.transport.listInstruments).toHaveBeenCalledTimes(3);
		expect(h.snapshot.loadingInstruments).toBe(true);
		catalog.resolve({
			instruments: [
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
					priceDecimals: 3,
					volumeDecimals: 8
				}
			],
			stale: false,
			syncedAt: 1700000000000
		});
		await pending;
		expect(h.snapshot).toMatchObject({
			priceDecimals: 3,
			loadingInstruments: false,
			instrumentsStale: false,
			instrumentsError: null
		});
		await h.session.ensureInstrumentsLoaded();
		expect(h.transport.listInstruments).toHaveBeenCalledTimes(3);
	});

	it.each(['provider', 'network', 'malformed'])(
		'marks a %s catalog failure stale and retries on reopening the empty switcher',
		async (kind) => {
			const h = harness();
			if (kind === 'provider') {
				h.transport.listInstruments.mockRejectedValueOnce(new Error('Provider unavailable'));
			}
			if (kind === 'network') {
				h.transport.listInstruments.mockRejectedValueOnce(new Error('offline'));
			}
			if (kind === 'malformed') {
				h.transport.listInstruments.mockResolvedValueOnce({} as InstrumentsResponse);
			}
			await h.session.ensureInstrumentsLoaded();
			expect(h.snapshot).toMatchObject({
				instruments: [],
				instrumentsStale: true,
				loadingInstruments: false,
				error: null
			});
			expect(h.snapshot.instrumentsError).toBeTruthy();
			h.transport.listInstruments.mockResolvedValueOnce({
				instruments: [],
				stale: false,
				syncedAt: null
			});
			await h.session.ensureInstrumentsLoaded();
			expect(h.transport.listInstruments).toHaveBeenCalledTimes(4);
			expect(h.snapshot).toMatchObject({
				instrumentsStale: false,
				instrumentsError: null,
				loadingInstruments: false
			});
		}
	);

	it.each(['success', 'failure'])(
		'ignores late catalog %s and aborts the request after disposal',
		async (outcome) => {
			const h = harness();
			const catalog = deferred<InstrumentsResponse>();
			h.transport.listInstruments.mockReturnValueOnce(catalog.promise);
			const pending = h.session.ensureInstrumentsLoaded();
			await Promise.resolve();
			h.session.dispose();
			const disposed = h.snapshot;
			expect(h.transport.listInstruments.mock.calls[0][0].aborted).toBe(true);
			if (outcome === 'success') catalog.resolve({ instruments: [], stale: false, syncedAt: null });
			else catalog.reject(new Error('late catalog failure'));
			await pending;
			expect(h.snapshot).toBe(disposed);
		}
	);

	it.each(['same Instrument', 'another Instrument', 'Instrument then Timeframe'])(
		'retains Candles only for the displayed Instrument on failure: %s',
		async (mode) => {
			const h = harness();
			if (mode === 'Instrument then Timeframe') {
				h.transport.loadCandles.mockReturnValueOnce(new Promise(() => {}));
				void h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
			}
			h.transport.loadCandles.mockRejectedValueOnce(new Error('Upstream unavailable'));
			const instrument = mode === 'same Instrument' ? 'KRAKEN:BTC/USD' : 'KRAKEN:ETH/USD';
			await h.session.select({ instrument, timeframe: '4H', priceDecimals: 2 });
			expect(h.snapshot).toMatchObject({
				selectedInstrument: instrument,
				selectedTimeframe: '4H',
				loadedInstrument: instrument,
				loadedTimeframe: mode === 'same Instrument' ? '1D' : '4H',
				candles: mode === 'same Instrument' ? candles : [],
				error: 'Upstream unavailable',
				stale: true,
				loadingInstrument: false,
				loadingTimeframe: null
			});
		}
	);

	it('ignores obsolete errors and completion while a newer target is pending', async () => {
		const h = harness();
		const old = deferred<CandlesResponse>();
		h.transport.loadCandles
			.mockReturnValueOnce(old.promise)
			.mockReturnValueOnce(new Promise(() => {}));
		const first = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
		await Promise.resolve();
		void h.session.select({ instrument: 'KRAKEN:DOGE/USD', timeframe: '4H' });
		const current = h.snapshot;
		old.reject(new Error('old network failure'));
		await first;
		expect(h.snapshot).toBe(current);
		expect(h.snapshot).toMatchObject({
			loadingInstrument: true,
			selectedInstrument: 'KRAKEN:DOGE/USD',
			error: null
		});
		h.session.dispose();
	});

	it('retries failures and different loaded identities, deduplicates pending targets, and skips a successfully loaded target', async () => {
		const h = harness();
		h.transport.loadCandles.mockRejectedValueOnce(new Error('offline'));
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		const retry = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(retry.promise);
		const pending = h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);
		retry.resolve(candlesPayload('KRAKEN:BTC/USD'));
		await pending;
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);
		expect(h.snapshot.error).toBeNull();
		expect(h.snapshot.loadedTimeframe).toBe('4H');
	});

	it('refresh() bypasses successful-selection deduplication while preserving ownership checks', async () => {
		const h = harness();
		h.transport.loadCandles.mockResolvedValueOnce(candlesPayload('KRAKEN:BTC/USD', '1D', 250));
		await h.session.refresh();
		expect(h.transport.loadCandles).toHaveBeenCalledTimes(1);
		expect(h.snapshot.candles[0].close).toBe(250);
	});

	it('clears an initial error after recovery on the same selection', async () => {
		const h = harness({ ...initial, error: 'initial failure', stale: true });
		h.transport.loadCandles.mockResolvedValueOnce(candlesPayload('KRAKEN:BTC/USD', '1D'));
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(h.snapshot).toMatchObject({
			error: null,
			stale: false,
			loadedInstrument: 'KRAKEN:BTC/USD'
		});
	});

	it('aborts pending Candles and ignores late completion after disposal', async () => {
		const h = harness();
		const result = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(result.promise);
		const pending = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		await Promise.resolve();
		h.session.dispose();
		const disposed = h.snapshot;
		expect(h.transport.loadCandles.mock.calls[0][1].aborted).toBe(true);
		result.resolve(candlesPayload());
		await pending;
		expect(h.snapshot).toBe(disposed);
	});

	it('acknowledges selection immediately, aborts its predecessor, and ignores obsolete completion', async () => {
		const h = harness();
		const old = deferred<CandlesResponse>();
		const newer = deferred<CandlesResponse>();
		h.transport.loadCandles.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
		const first = h.session.select({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '1D',
			priceDecimals: 2
		});
		await Promise.resolve();
		expect(h.snapshot).toMatchObject({
			selectedInstrument: 'KRAKEN:ETH/USD',
			loadedInstrument: 'KRAKEN:BTC/USD',
			loadingInstrument: true,
			candles
		});
		const second = h.session.select({
			instrument: 'KRAKEN:ETH/USD',
			timeframe: '4H',
			priceDecimals: 2
		});
		expect(h.transport.loadCandles.mock.calls[0][1].aborted).toBe(true);
		newer.resolve(candlesPayload());
		await second;
		const latest = h.snapshot;
		old.resolve(candlesPayload('KRAKEN:ETH/USD', '1D', 300));
		await first;
		expect(h.snapshot).toBe(latest);
		expect(h.snapshot).toMatchObject({
			selectedInstrument: 'KRAKEN:ETH/USD',
			selectedTimeframe: '4H',
			loadedInstrument: 'KRAKEN:ETH/USD',
			loadedTimeframe: '4H',
			loadingInstrument: false,
			loadingTimeframe: null,
			error: null,
			priceDecimals: 2,
			candles: [{ ...candles[0], close: 200 }]
		});
	});

	it('starts live activity once and permanently ignores callbacks and commands after disposal', async () => {
		const h = harness();
		h.session.start();
		h.session.start();
		expect(h.createLiveClient).toHaveBeenCalledTimes(1);
		expect(h.live.connect).toHaveBeenCalledWith('KRAKEN:BTC/USD', '1D');
		h.callbacks.onStatusChange?.('live');
		expect(h.snapshot.status).toBe('live');
		h.session.dispose();
		const disposed = h.snapshot;
		h.callbacks.onStatusChange?.('stale');
		h.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				...candles[0],
				close: 109
			}
		]);
		h.session.start();
		await h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		await h.session.ensureInstrumentsLoaded();
		h.session.dispose();
		expect(h.snapshot).toBe(disposed);
		expect(h.live.disconnect).toHaveBeenCalledTimes(1);
		expect(h.createLiveClient).toHaveBeenCalledTimes(1);
		expect(h.transport.loadCandles).not.toHaveBeenCalled();
		expect(h.transport.listInstruments).not.toHaveBeenCalled();
	});

	it('cannot start a session disposed before startup', () => {
		const h = harness();
		h.session.dispose();
		h.session.start();
		expect(h.createLiveClient).not.toHaveBeenCalled();
	});

	it('publishes seeded Candles immediately without transport or live activity', () => {
		const transport = {
			loadCandles: vi.fn<MarketDataTransport['loadCandles']>(),
			listInstruments: vi.fn<MarketDataTransport['listInstruments']>()
		};
		const createLiveClient = vi.fn();
		const session = createMarketDataSession(initial, { transport, createLiveClient });
		const snapshots: unknown[] = [];
		const unsubscribe = session.subscribe((value) => snapshots.push(value));
		expect(snapshots).toEqual([
			expect.objectContaining({
				selectedInstrument: 'KRAKEN:BTC/USD',
				loadedInstrument: 'KRAKEN:BTC/USD',
				selectedTimeframe: '1D',
				loadedTimeframe: '1D',
				candles,
				error: null
			})
		]);
		expect(transport.loadCandles).not.toHaveBeenCalled();
		expect(transport.listInstruments).not.toHaveBeenCalled();
		expect(createLiveClient).not.toHaveBeenCalled();
		unsubscribe();
	});

	it('propagates delayed and market_closed statuses while historical staleness overrides all live statuses', async () => {
		const h = harness({
			...initial,
			instrument: 'NASDAQ:AAPL',
			stale: false
		});
		h.session.start();
		expect(h.snapshot.status).toBe('reconnecting');

		h.callbacks.onStatusChange?.('delayed');
		expect(h.snapshot.connectionStatus).toBe('delayed');
		expect(h.snapshot.status).toBe('delayed');

		h.callbacks.onStatusChange?.('market_closed');
		expect(h.snapshot.connectionStatus).toBe('market_closed');
		expect(h.snapshot.status).toBe('market_closed');

		// Stale response overrides market_closed / delayed / live / reconnecting
		h.transport.loadCandles.mockResolvedValueOnce({
			instrument: 'NASDAQ:AAPL',
			timeframe: '4H',
			candles,
			stale: true,
			error: 'Upstream unavailable'
		});
		await h.session.select({ instrument: 'NASDAQ:AAPL', timeframe: '4H' });
		expect(h.snapshot.stale).toBe(true);
		expect(h.snapshot.status).toBe('stale');

		for (const next of ['live', 'delayed', 'market_closed', 'reconnecting'] as const) {
			h.callbacks.onStatusChange?.(next);
			expect(h.snapshot.connectionStatus).toBe(next);
			expect(h.snapshot.status).toBe('stale');
		}

		// Fresh load restores live status
		h.callbacks.onStatusChange?.('delayed');
		h.transport.loadCandles.mockResolvedValueOnce({
			instrument: 'NASDAQ:AAPL',
			timeframe: '1D',
			candles,
			stale: false
		});
		await h.session.select({ instrument: 'NASDAQ:AAPL', timeframe: '1D' });
		expect(h.snapshot.stale).toBe(false);
		expect(h.snapshot.status).toBe('delayed');
	});

	it('refreshes the Instrument catalog and provider availability when refreshInstruments is called', async () => {
		const ethInstrument = {
			id: 'KRAKEN:ETH/USD',
			provider: 'kraken' as const,
			assetClass: 'crypto' as const,
			exchange: 'KRAKEN',
			symbol: 'ETH/USD',
			displayName: 'ETH/USD',
			base: 'ETH',
			quote: 'USD',
			wireSymbol: 'ETH/USD',
			priceDecimals: 2,
			volumeDecimals: 8
		};
		const h = harness();
		h.transport.listInstruments
			.mockResolvedValueOnce({
				instruments: [ethInstrument],
				stale: false,
				syncedAt: 1000
			})
			.mockResolvedValueOnce({ instruments: [], stale: false, syncedAt: null })
			.mockResolvedValueOnce({
				instruments: [],
				stale: false,
				syncedAt: 1000,
				providers: {
					kraken: { available: true },
					alpaca: { available: false, reason: 'Configure Alpaca' }
				}
			})
			.mockResolvedValue({
				instruments: [
					ethInstrument,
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
				],
				stale: false,
				syncedAt: 2000,
				providers: {
					kraken: { available: true },
					alpaca: { available: true }
				}
			});

		await h.session.ensureInstrumentsLoaded();
		expect(h.snapshot.instruments).toHaveLength(1);
		expect(h.snapshot.providers.alpaca?.available).toBe(false);

		// Repeated ensureInstrumentsLoaded is a no-op once loaded
		await h.session.ensureInstrumentsLoaded();
		expect(h.transport.listInstruments).toHaveBeenCalledTimes(3);

		// refreshInstruments forces a reload (e.g. after Alpaca credentials are applied)
		await h.session.refreshInstruments();
		expect(h.transport.listInstruments).toHaveBeenCalledTimes(6);
		expect(h.snapshot.instruments.map((i) => i.id).sort()).toEqual([
			'KRAKEN:ETH/USD',
			'NASDAQ:AAPL'
		]);
		expect(h.snapshot.providers.alpaca?.available).toBe(true);
	});

	describe('history repair recovery', () => {
		it('pauses live updates, invalidates old token, refreshes history bypassing dedupe, resets monthly accounting, and resumes after non-stale baseline', async () => {
			const monthlySeed: MarketDataSeed = {
				...initial,
				timeframe: '1M',
				candles: [
					{
						openTime: 1704067200,
						open: 100,
						high: 110,
						low: 90,
						close: 105,
						volume: 1000,
						isClosed: false
					}
				]
			};
			const h = harness(monthlySeed);
			h.session.start();

			// Accumulate daily contributions into the monthly forming candle before disruption.
			// First daily update anchors the day's baseline (volume stays 1000); second adds delta +50 -> 1050.
			h.callbacks.onUpdate([
				{
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1M',
					volumeMode: 'daily',
					openTime: 1704153600,
					open: 105,
					high: 112,
					low: 101,
					close: 111,
					volume: 200
				},
				{
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1M',
					volumeMode: 'daily',
					openTime: 1704153600,
					open: 105,
					high: 113,
					low: 101,
					close: 112,
					volume: 250
				}
			]);
			expect(h.snapshot.candles[0].volume).toBe(1050);

			const repair = deferred<CandlesResponse>();
			h.transport.loadCandles.mockReturnValueOnce(repair.promise);

			h.callbacks.onRecoveryRequired?.({ reason: 'overflow' });

			expect(h.live.disconnect).toHaveBeenCalledTimes(1);
			expect(h.transport.loadCandles).toHaveBeenCalledTimes(1);
			expect(h.snapshot.status).toBe('stale');

			// Late live update while paused must be ignored.
			h.callbacks.onUpdate([
				{
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1M',
					volumeMode: 'daily',
					openTime: 1704153600,
					open: 105,
					high: 999,
					low: 101,
					close: 999,
					volume: 999
				}
			]);
			expect(h.snapshot.candles[0].close).toBe(112);

			// Non-stale baseline arrives -> resets monthly accounting and resumes live.
			repair.resolve({
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1M',
				candles: [
					{
						openTime: 1704067200,
						open: 100,
						high: 120,
						low: 90,
						close: 118,
						volume: 1500,
						isClosed: false
					}
				],
				stale: false
			});
			await vi.waitFor(() => {
				expect(h.live.subscribe).toHaveBeenCalledTimes(1);
			});
			expect(h.live.subscribe).toHaveBeenCalledWith('KRAKEN:BTC/USD', '1M');
			expect(h.snapshot.candles[0].volume).toBe(1500);

			// Fresh daily contribution on the same day must NOT subtract old lastDailyVolume (250) from 260;
			// it establishes a new baseline anchor (volume stays 1500), and subsequent +40 yields 1540.
			h.callbacks.onUpdate([
				{
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1M',
					volumeMode: 'daily',
					openTime: 1704153600,
					open: 118,
					high: 121,
					low: 117,
					close: 120,
					volume: 260
				},
				{
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1M',
					volumeMode: 'daily',
					openTime: 1704153600,
					open: 118,
					high: 122,
					low: 117,
					close: 121,
					volume: 300
				}
			]);
			expect(h.snapshot.candles[0].volume).toBe(1540);
		});

		it('refuses to resume live on stale fallback or error, preserves candles, and retries with exponential backoff', async () => {
			vi.useFakeTimers();
			try {
				const h = harness();
				h.session.start();

				const staleFallback: Candle = { ...candles[0], close: 107 };
				const freshBaseline: Candle = { ...candles[0], close: 115 };
				h.transport.loadCandles
					.mockResolvedValueOnce({
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						candles: [staleFallback],
						stale: true,
						error: 'upstream rate limited'
					})
					.mockRejectedValueOnce(new Error('network still down'))
					.mockResolvedValueOnce({
						instrument: 'KRAKEN:BTC/USD',
						timeframe: '1D',
						candles: [freshBaseline],
						stale: false
					});

				await h.session.requestRecovery('resume');

				// Stale fallback is displayed, but live MUST NOT resume.
				expect(h.snapshot.candles).toEqual([staleFallback]);
				expect(h.snapshot.stale).toBe(true);
				expect(h.snapshot.status).toBe('stale');
				expect(h.snapshot.error).toBe('upstream rate limited');
				expect(h.live.subscribe).not.toHaveBeenCalled();

				// 1s backoff -> second attempt rejects; preserves displayed candles and stays paused.
				await vi.advanceTimersByTimeAsync(1_000);
				expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);
				expect(h.snapshot.candles).toEqual([staleFallback]);
				expect(h.snapshot.error).toBe('network still down');
				expect(h.live.subscribe).not.toHaveBeenCalled();

				// 2s exponential backoff -> third attempt succeeds non-stale and resumes live!
				await vi.advanceTimersByTimeAsync(1_999);
				expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);
				await vi.advanceTimersByTimeAsync(1);
				expect(h.transport.loadCandles).toHaveBeenCalledTimes(3);
				expect(h.snapshot.candles).toEqual([freshBaseline]);
				expect(h.snapshot.stale).toBe(false);
				expect(h.live.subscribe).toHaveBeenCalledTimes(1);
				expect(h.live.subscribe).toHaveBeenCalledWith('KRAKEN:BTC/USD', '1D');
			} finally {
				vi.useRealTimers();
			}
		});

		it('coalesces simultaneous recovery triggers into a single-flight history refresh', async () => {
			const h = harness();
			h.session.start();

			const repair = deferred<CandlesResponse>();
			h.transport.loadCandles.mockReturnValueOnce(repair.promise);

			const p1 = h.session.requestRecovery('upstream_reconnect');
			const p2 = h.session.requestRecovery('resume');
			const p3 = h.session.requestRecovery('network_restore');
			h.callbacks.onRecoveryRequired?.({ reason: 'overflow' });

			expect(h.transport.loadCandles).toHaveBeenCalledTimes(1);

			repair.resolve({
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				candles: [{ ...candles[0], close: 130 }],
				stale: false
			});
			await Promise.all([p1, p2, p3]);

			expect(h.transport.loadCandles).toHaveBeenCalledTimes(1);
			expect(h.live.subscribe).toHaveBeenCalledTimes(1);
		});

		it('cancels recovery on selection change or disposal and ignores obsolete recovery completions', async () => {
			vi.useFakeTimers();
			try {
				const h = harness();
				h.session.start();

				const obsoleteRepair = deferred<CandlesResponse>();
				h.transport.loadCandles
					.mockReturnValueOnce(obsoleteRepair.promise)
					.mockResolvedValueOnce(candlesPayload('KRAKEN:ETH/USD', '4H', 250));

				const pendingRecovery = h.session.requestRecovery('network_restore');
				await h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });

				obsoleteRepair.resolve(candlesPayload('KRAKEN:BTC/USD', '1D', 999));
				await pendingRecovery;

				expect(h.snapshot.loadedInstrument).toBe('KRAKEN:ETH/USD');
				expect(h.snapshot.loadedTimeframe).toBe('4H');
				expect(h.snapshot.candles[0].close).toBe(250);
				expect(h.live.subscribe).toHaveBeenCalledTimes(1);
				expect(h.live.subscribe).toHaveBeenCalledWith('KRAKEN:ETH/USD', '4H');

				// Failed recovery followed by dispose must never fire retry timers.
				h.transport.loadCandles.mockRejectedValueOnce(new Error('offline'));
				await h.session.requestRecovery('resume');
				h.session.dispose();
				await vi.advanceTimersByTimeAsync(60_000);
				expect(h.transport.loadCandles).toHaveBeenCalledTimes(3);
				expect(h.live.subscribe).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it('resumes live when explicit refresh() succeeds with a non-stale baseline while paused', async () => {
			vi.useFakeTimers();
			try {
				const h = harness();
				h.session.start();

				h.transport.loadCandles.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({
					instrument: 'KRAKEN:BTC/USD',
					timeframe: '1D',
					candles: [{ ...candles[0], close: 140 }],
					stale: false
				});

				await h.session.requestRecovery('overflow');
				expect(h.live.subscribe).not.toHaveBeenCalled();

				await h.session.refresh();
				expect(h.snapshot.stale).toBe(false);
				expect(h.snapshot.candles[0].close).toBe(140);
				expect(h.live.subscribe).toHaveBeenCalledTimes(1);
				expect(h.live.subscribe).toHaveBeenCalledWith('KRAKEN:BTC/USD', '1D');

				// Pending backoff timer was cancelled by explicit refresh.
				await vi.advanceTimersByTimeAsync(60_000);
				expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('provider configuration reconnect and clear', () => {
		const aaplSeed: MarketDataSeed = {
			instrument: 'NASDAQ:AAPL',
			timeframe: '1D',
			candles: [
				{
					openTime: 1704067200,
					open: 180,
					high: 185,
					low: 179,
					close: 182,
					volume: 1000,
					isClosed: true
				}
			],
			stale: false,
			error: null,
			instruments: [],
			instrumentsStale: false
		};

		it('reconnectProvider cancels recovery/in-flight history, disconnects old live token, ignores late frames, reloads, and resubscribes on non-stale baseline', async () => {
			const h = harness(aaplSeed);
			h.session.start();

			// Start an in-flight recovery that must be superseded by provider reconnect
			const oldRecovery = deferred<CandlesResponse>();
			const postApplyReload = deferred<CandlesResponse>();
			h.transport.loadCandles
				.mockReturnValueOnce(oldRecovery.promise)
				.mockReturnValueOnce(postApplyReload.promise);

			const pendingRecovery = h.session.requestRecovery('upstream_reconnect');
			expect(h.transport.loadCandles).toHaveBeenCalledTimes(1);

			const reconnectPromise = h.session.reconnectProvider();
			expect(h.live.disconnect).toHaveBeenCalledTimes(2);
			expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);

			// Late pre-change live frame arriving while reload is in flight must be ignored
			h.callbacks.onUpdate([
				{
					instrument: 'NASDAQ:AAPL',
					timeframe: '1D',
					volumeMode: 'total',
					openTime: 1704067200,
					open: 180,
					high: 999,
					low: 179,
					close: 999,
					volume: 9999
				}
			]);
			expect(h.snapshot.candles[0].close).toBe(182);

			// Obsolete recovery completion must be ignored
			oldRecovery.resolve(candlesPayload('NASDAQ:AAPL', '1D', 777));
			await pendingRecovery;
			expect(h.snapshot.candles[0].close).toBe(182);
			expect(h.live.subscribe).not.toHaveBeenCalled();

			// Fresh post-apply baseline arrives -> replaces candles and resubscribes live
			postApplyReload.resolve({
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				candles: [
					{
						openTime: 1704067200,
						open: 190,
						high: 195,
						low: 189,
						close: 194,
						volume: 2000,
						isClosed: false
					}
				],
				stale: false
			});
			await reconnectPromise;

			expect(h.snapshot.candles[0].close).toBe(194);
			expect(h.snapshot.stale).toBe(false);
			expect(h.live.subscribe).toHaveBeenCalledTimes(1);
			expect(h.live.subscribe).toHaveBeenCalledWith('NASDAQ:AAPL', '1D');

			// Post-reconnect live update applies cleanly
			h.callbacks.onUpdate([
				{
					instrument: 'NASDAQ:AAPL',
					timeframe: '1D',
					volumeMode: 'total',
					openTime: 1704067200,
					open: 190,
					high: 198,
					low: 189,
					close: 197,
					volume: 2500
				}
			]);
			expect(h.snapshot.candles[0].close).toBe(197);
		});

		it('reconnectProvider keeps live paused and surfaces visible error when post-apply reload fails', async () => {
			const h = harness(aaplSeed);
			h.session.start();

			const providerErr = Object.assign(new Error('Alpaca feed unavailable'), {
				code: 'provider_failure'
			});
			h.transport.loadCandles.mockRejectedValueOnce(providerErr);

			await h.session.reconnectProvider();

			expect(h.live.disconnect).toHaveBeenCalledTimes(1);
			expect(h.live.subscribe).not.toHaveBeenCalled();
			expect(h.snapshot.stale).toBe(true);
			expect(h.snapshot.status).toBe('stale');
			expect(h.snapshot.error).toBe('Alpaca feed unavailable');
			expect(h.snapshot.errorCode).toBe('provider_failure');
		});

		it('disconnectProvider cancels recovery, disconnects live, and retains cached candles and selected Stock with provider_unavailable', async () => {
			vi.useFakeTimers();
			try {
				const h = harness(aaplSeed);
				h.session.start();

				const inFlight = deferred<CandlesResponse>();
				h.transport.loadCandles.mockReturnValueOnce(inFlight.promise);
				const pending = h.session.requestRecovery('resume');

				h.session.disconnectProvider('Configure Alpaca to continue.', 'provider_unavailable');

				expect(h.live.disconnect).toHaveBeenCalledTimes(2);
				expect(h.snapshot.selectedInstrument).toBe('NASDAQ:AAPL');
				expect(h.snapshot.loadedInstrument).toBe('NASDAQ:AAPL');
				expect(h.snapshot.candles).toHaveLength(1);
				expect(h.snapshot.candles[0].close).toBe(182);
				expect(h.snapshot.stale).toBe(true);
				expect(h.snapshot.status).toBe('stale');
				expect(h.snapshot.error).toBe('Configure Alpaca to continue.');
				expect(h.snapshot.errorCode).toBe('provider_unavailable');

				// In-flight pre-clear load completion and late live frames must be ignored
				inFlight.resolve(candlesPayload('NASDAQ:AAPL', '1D', 555));
				await pending;
				h.callbacks.onUpdate([
					{
						instrument: 'NASDAQ:AAPL',
						timeframe: '1D',
						volumeMode: 'total',
						openTime: 1704067200,
						open: 180,
						high: 600,
						low: 179,
						close: 600,
						volume: 9999
					}
				]);
				expect(h.snapshot.candles[0].close).toBe(182);
				expect(h.live.subscribe).not.toHaveBeenCalled();

				// No recovery timer fires after disconnectProvider
				await vi.advanceTimersByTimeAsync(60_000);
				expect(h.transport.loadCandles).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});
	});
});

describe('automatic archive history', () => {
	it('publishes older history while preserving live Candles and cancels on selection changes', async () => {
		const result = deferred<CandlesResponse>();
		const backfillHistory = vi.fn().mockReturnValue(result.promise);
		const session = createMarketDataSession(initial, {
			transport: {
				loadCandles: vi.fn().mockResolvedValue(candlesPayload()),
				listInstruments: vi.fn(),
				backfillHistory
			},
			createLiveClient: () => ({
				connect() {},
				subscribe() {},
				disconnect() {},
				getStatus: () => 'live'
			})
		});
		let snapshot = initial.candles;
		session.subscribe((value) => {
			snapshot = value.candles;
		});
		session.start();
		expect(backfillHistory).toHaveBeenCalledOnce();
		const older = { ...candles[0], openTime: 1609459200, isClosed: true };
		result.resolve({
			instrument: initial.instrument,
			timeframe: '1D',
			candles: [older, { ...candles[0], close: 1 }],
			stale: false
		});
		await vi.waitFor(() => expect(snapshot).toHaveLength(2));
		expect(snapshot[1].close).toBe(105);
		const signal = backfillHistory.mock.calls[0][1] as AbortSignal;
		await session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		expect(signal.aborted).toBe(true);
		expect(backfillHistory).toHaveBeenCalledOnce();
		session.dispose();
	});
});

it('rejects archive results after switching away and back to the same selection', async () => {
	const old = deferred<CandlesResponse>();
	const current = deferred<CandlesResponse>();
	const backfillHistory = vi
		.fn()
		.mockReturnValueOnce(old.promise)
		.mockReturnValueOnce(current.promise);
	const session = createMarketDataSession(initial, {
		transport: {
			loadCandles: vi
				.fn()
				.mockImplementation((selection: import('#lib/market/session.ts').MarketSelection) =>
					Promise.resolve(candlesPayload(selection.instrument, selection.timeframe))
				),
			listInstruments: vi.fn(),
			backfillHistory
		},
		createLiveClient: () => ({
			connect() {},
			subscribe() {},
			disconnect() {},
			getStatus: () => 'live'
		})
	});
	let count = 0;
	session.subscribe((value) => {
		count = value.candles.length;
	});
	session.start();
	const firstSignal = backfillHistory.mock.calls[0][1] as AbortSignal;
	await session.select({ instrument: initial.instrument, timeframe: '1H' });
	await session.select({ instrument: initial.instrument, timeframe: '1D' });
	old.resolve({
		instrument: initial.instrument,
		timeframe: '1D',
		candles: [candles[0], { ...candles[0], openTime: 1 }],
		stale: false
	});
	await Promise.resolve();
	expect(firstSignal.aborted).toBe(true);
	expect(count).toBe(1);
	expect(backfillHistory).toHaveBeenCalledTimes(2);
	session.dispose();
	expect((backfillHistory.mock.calls[1][1] as AbortSignal).aborted).toBe(true);
});

it('retries silent archive failure after cooldown and cancels its retry timer on dispose', async () => {
	vi.useFakeTimers();
	try {
		const backfillHistory = vi.fn().mockRejectedValue(new Error('offline'));
		const session = createMarketDataSession(initial, {
			transport: { loadCandles: vi.fn(), listInstruments: vi.fn(), backfillHistory },
			createLiveClient: () => ({
				connect() {},
				subscribe() {},
				disconnect() {},
				getStatus: () => 'live'
			})
		});
		let error: string | null = null;
		session.subscribe((value) => {
			error = value.error;
		});
		session.start();
		await vi.advanceTimersByTimeAsync(299_999);
		expect(backfillHistory).toHaveBeenCalledOnce();
		expect(error).toBeNull();
		await vi.advanceTimersByTimeAsync(1);
		expect(backfillHistory).toHaveBeenCalledTimes(2);
		session.dispose();
		await vi.advanceTimersByTimeAsync(600_000);
		expect(backfillHistory).toHaveBeenCalledTimes(2);
	} finally {
		vi.useRealTimers();
	}
});

it('prepends OKX intraday pages without replacing newer snapshots and stops at exhaustion', async () => {
	const instrument = 'OKX:BTC/USDT';
	const selection = { instrument, timeframe: '1H' } as const;
	const old = deferred<CandlesResponse>();
	const next = deferred<CandlesResponse>();
	const backfillHistory = vi
		.fn()
		.mockReturnValueOnce(old.promise)
		.mockReturnValueOnce(next.promise)
		.mockResolvedValue({ ...selection, stale: false, candles: [] });
	const session = createMarketDataSession(
		{ ...initial, ...selection },
		{
			transport: {
				loadCandles: vi
					.fn()
					.mockImplementation((s: MarketSelection) =>
						Promise.resolve(candlesPayload(s.instrument, s.timeframe))
					),
				listInstruments: vi.fn(),
				backfillHistory
			},
			createLiveClient: () => ({
				connect() {},
				subscribe() {},
				disconnect() {},
				getStatus: () => 'live'
			})
		}
	);
	let visible = initial.candles;
	session.subscribe((s) => (visible = s.candles));
	session.start();
	expect(backfillHistory).toHaveBeenCalledOnce();
	await session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '1H' });
	await session.select(selection);
	expect((backfillHistory.mock.calls[0][1] as AbortSignal).aborted).toBe(true);
	old.resolve({ ...selection, stale: false, candles: [{ ...candles[0], openTime: 1 }] });
	next.resolve({
		...selection,
		stale: false,
		candles: [
			{ ...candles[0], openTime: 2, isClosed: true },
			{ ...candles[0], close: 1 }
		]
	});
	await vi.waitFor(() => expect(backfillHistory).toHaveBeenCalledTimes(3));
	expect(visible.map((c) => [c.openTime, c.close])).toEqual([
		[2, 105],
		[candles[0].openTime, 200]
	]);
	session.dispose();
});

it('keeps completed and newer OKX snapshots across UTC month rollover and a lagging recovery', async () => {
	const instrument = 'OKX:BTC/TRY';
	const timeframe = '1M';
	const h = harness({ ...initial, instrument, timeframe });
	h.session.start();
	const january = { ...candles[0], close: 108, volume: 1200, isClosed: true };
	const february = {
		...candles[0],
		openTime: Date.parse('2024-02-01') / 1000,
		close: 107,
		volume: 24
	};
	const send = (c: Candle) =>
		h.callbacks.onUpdate([{ ...c, instrument, timeframe, volumeMode: 'total' }]);
	send(january);
	send(candles[0]);
	send(february);
	send(february);
	send({ ...february, close: 101, volume: 19 });
	expect(h.snapshot.candles).toEqual([january, february]);
	h.transport.loadCandles.mockResolvedValueOnce({
		instrument,
		timeframe,
		stale: false,
		candles: [{ ...february, close: 101, volume: 19 }]
	});
	await h.session.requestRecovery('resume');
	expect(h.snapshot.candles).toEqual([january, february]);
	h.session.dispose();
});

it('retires the OKX stream immediately on a pending switch and resubscribes on rapid return', async () => {
	const instrument = 'OKX:BTC/TRY';
	const h = harness({ ...initial, instrument });
	h.session.start();
	const other = deferred<CandlesResponse>();
	h.transport.loadCandles
		.mockReturnValueOnce(other.promise)
		.mockResolvedValueOnce({ ...candlesPayload(instrument, '1D', 104), candles });
	const pending = h.session.select({ instrument, timeframe: '1H' });
	h.callbacks.onUpdate([
		{ ...candles[0], close: 106, volume: 1200, instrument, timeframe: '1D', volumeMode: 'total' }
	]);
	expect(h.snapshot.candles[0].close).toBe(105);
	await h.session.select({ instrument, timeframe: '1D' });
	other.resolve(candlesPayload(instrument, '1H', 103));
	await pending;
	expect(h.live.subscribe).toHaveBeenLastCalledWith(instrument, '1D');
	expect(h.snapshot.loadedTimeframe).toBe('1D');
	h.session.dispose();
});

it('keeps an OKX tick received while the same chart refreshes', async () => {
	const instrument = 'OKX:BTC/TRY';
	const h = harness({
		...initial,
		instrument,
		providers: { okx: { available: true, stale: false } }
	});
	h.session.start();
	const history = deferred<CandlesResponse>();
	h.transport.loadCandles.mockReturnValueOnce(history.promise);
	const pending = h.session.refresh();
	h.callbacks.onUpdate([
		{
			...candles[0],
			close: 106,
			volume: 1200,
			instrument,
			timeframe: '1D',
			volumeMode: 'total'
		}
	]);
	history.resolve({ instrument, timeframe: '1D', candles, stale: false });
	await pending;
	expect(h.snapshot.candles[0]).toMatchObject({ close: 106, volume: 1200 });
	h.session.dispose();
});

it('publishes healthy catalogs while OKX is pending and retries only the failed provider', async () => {
	const h = harness();
	const pending = deferred<InstrumentsResponse>();
	const empty = { instruments: [], stale: false, syncedAt: 1 };
	h.transport.listInstruments.mockImplementation(async (_, provider) => {
		if (provider === 'okx') return pending.promise;
		return {
			...empty,
			instruments: [
				{
					id: provider === 'alpaca' ? 'NASDAQ:AAPL' : 'KRAKEN:BTC/USD',
					provider,
					assetClass: provider === 'alpaca' ? 'us_equity' : 'crypto',
					exchange: '',
					symbol: 'BTC/USD',
					displayName: '',
					wireSymbol: '',
					base: null,
					quote: null,
					priceDecimals: 2,
					volumeDecimals: 0
				}
			]
		};
	});
	const opening = h.session.ensureInstrumentsLoaded();
	await Promise.resolve();
	expect(h.snapshot.instruments.map((i) => i.id).sort()).toEqual(['KRAKEN:BTC/USD', 'NASDAQ:AAPL']);
	pending.reject(Error('offline'));
	await opening;
	expect(h.snapshot.instrumentsError).toContain('OKX');
	h.transport.listInstruments.mockClear().mockResolvedValue(empty);
	await h.session.ensureInstrumentsLoaded();
	expect(h.transport.listInstruments.mock.calls.map((c) => c[1])).toEqual(['okx']);
	expect(h.snapshot.instrumentsError).toBeNull();
	expect(h.snapshot.instruments).toHaveLength(2);
});

it('distinguishes an OKX outage from confirmed removal, preserving the selected chart through late replies', async () => {
	const instrument = 'OKX:BTC/USDT';
	const h = harness({ ...initial, instrument });
	const old = deferred<InstrumentsResponse>();
	h.transport.listInstruments
		.mockReturnValueOnce(old.promise)
		.mockRejectedValueOnce(Error('offline'));
	const pending = h.session.ensureInstrumentsLoaded({ provider: 'okx' });
	await h.session.ensureInstrumentsLoaded({ provider: 'okx', force: true });
	expect(h.snapshot).toMatchObject({
		selectedInstrument: instrument,
		candles,
		instrumentsStale: true,
		unavailable: false
	});
	await h.session.ensureInstrumentsLoaded({ provider: 'okx', force: true });
	old.reject(Error('obsolete'));
	await pending;
	expect(h.snapshot).toMatchObject({
		selectedInstrument: instrument,
		candles,
		instrumentsStale: false,
		unavailable: true,
		status: 'stale'
	});
});

it('rejects cached Candles for a different Exchange when OKX has no matching data', async () => {
	const h = harness();
	const instrument = 'OKX:BTC/USD';
	h.transport.loadCandles.mockResolvedValueOnce({
		...candlesPayload('KRAKEN:BTC/USD', '1D'),
		stale: true
	});
	await h.session.select({ instrument, timeframe: '1D' });
	expect(h.snapshot).toMatchObject({
		loadedInstrument: instrument,
		candles: [],
		stale: true
	});
	expect(h.snapshot.error).toBeTruthy();
});

it('ignores a superseded regional catalog continuation after Europe → Global', async () => {
	const instrument = 'OKX:BTC/USDT';
	const h = harness({ ...initial, instrument });
	h.session.start();
	const europe = deferred<InstrumentsResponse>();
	h.transport.listInstruments
		.mockReturnValueOnce(europe.promise)
		.mockRejectedValueOnce(Error('offline'));
	h.transport.loadCandles
		.mockResolvedValueOnce(candlesPayload(instrument, '1D', 106))
		.mockRejectedValueOnce(Error('obsolete refresh'));
	const pending = h.session.changeOkxRegion();
	await h.session.changeOkxRegion();
	europe.resolve({ instruments: [], stale: false, syncedAt: null });
	await pending;
	expect(h.snapshot).toMatchObject({ unavailable: false, error: null, candles: [{ close: 106 }] });
	h.session.dispose();
});

it('rejects late Global ticks, status and recovery callbacks even after returning to Global', async () => {
	const instrument = 'OKX:BTC/USDT';
	const h = harness({ ...initial, instrument });
	h.transport.listInstruments.mockRejectedValue(Error('catalog offline'));
	h.transport.loadCandles.mockResolvedValue(candlesPayload(instrument, '1D', 106));
	h.session.start();
	const previous = h.callbacks;
	await h.session.changeOkxRegion();
	await h.session.changeOkxRegion();
	h.callbacks.onStatusChange?.('live');
	previous.onUpdate([
		{ ...candles[0], instrument, timeframe: '1D', volumeMode: 'total', volume: 3000, close: 109 }
	]);
	previous.onStatusChange?.('stale');
	previous.onRecoveryRequired?.({ reason: 'expired' });
	expect(h.snapshot).toMatchObject({ status: 'live', candles: [{ close: 106 }] });
	h.session.dispose();
});

it('discards a late history page and recovery error after returning to the same OKX Pair and Region', async () => {
	const instrument = 'OKX:BTC/USDT';
	const selection = { instrument, timeframe: '1D' } as const;
	const history = deferred<CandlesResponse>();
	const recovery = deferred<CandlesResponse>();
	const backfill = vi
		.fn<NonNullable<MarketDataTransport['backfillHistory']>>()
		.mockReturnValueOnce(history.promise)
		.mockResolvedValue({ ...selection, stale: false, candles: [] });
	const h = harness({ ...initial, ...selection }, backfill);
	h.transport.listInstruments.mockRejectedValue(Error('catalog offline'));
	h.transport.loadCandles
		.mockReturnValueOnce(recovery.promise)
		.mockResolvedValueOnce(candlesPayload(instrument, '1D', 102))
		.mockResolvedValueOnce(candlesPayload(instrument, '1D', 107));
	h.session.start();
	const pending = h.session.requestRecovery('resume');
	await h.session.changeOkxRegion();
	await h.session.changeOkxRegion();
	expect(backfill.mock.calls[0][1].aborted).toBe(true);
	expect(h.transport.loadCandles.mock.calls[0][1].aborted).toBe(true);
	history.resolve({ ...selection, stale: false, candles: [{ ...candles[0], openTime: 1 }] });
	recovery.reject(Error('retired connection'));
	await pending;
	expect(h.snapshot).toMatchObject({ candles: [{ close: 107 }], error: null, stale: false });
	h.session.dispose();
});

it('permanently stops catalog and chart refresh on disposal', async () => {
	const h = harness({ ...initial, instrument: 'OKX:BTC/TRY' });
	h.session.dispose();
	await h.session.refresh();
	expect(h.transport.listInstruments).not.toHaveBeenCalled();
	expect(h.transport.loadCandles).not.toHaveBeenCalled();
});

it('repairs an interrupted OKX Candle after the socket has rolled forward', async () => {
	const instrument = 'OKX:BTC/TRY',
		timeframe = '1D';
	const h = harness({ ...initial, instrument, timeframe });
	h.session.start();
	const history = deferred<CandlesResponse>();
	h.transport.loadCandles.mockReturnValueOnce(history.promise);
	const next = { ...candles[0], openTime: 1704153600, volume: 2 };
	h.callbacks.onUpdate([{ ...next, instrument, timeframe, volumeMode: 'total' }]);
	const recovery = h.session.requestRecovery('upstream_reconnect');
	const confirmed = { ...candles[0], close: 109, volume: 1300, isClosed: true };
	history.resolve({ instrument, timeframe, candles: [confirmed], stale: false });
	await recovery;
	expect(h.snapshot.candles).toEqual([confirmed, next]);
	h.session.dispose();
});

it('accepts a confirmed OKX correction even when its total is lower', () => {
	const instrument = 'OKX:BTC/TRY',
		timeframe = '1D';
	const h = harness({ ...initial, instrument, timeframe });
	h.session.start();
	const confirmed = { ...candles[0], close: 102, volume: 950, isClosed: true };
	h.callbacks.onUpdate(
		[confirmed, candles[0]].map((c) => ({
			...c,
			instrument,
			timeframe,
			volumeMode: 'total' as const
		}))
	);
	expect(h.snapshot.candles).toEqual([confirmed]);
	h.session.dispose();
});

describe('Single-Instrument Chart Expressions in Market Data Session', () => {
	it('scales OHLC prices by 1.5, zeroes volume, and updates the Forming Candle across all five Timeframes', async () => {
		const h = harness();
		h.session.start();

		const baseCandle: Candle = {
			openTime: 1704067200,
			open: 100,
			high: 120,
			low: 90,
			close: 110,
			volume: 420,
			isClosed: false
		};

		const timeframes: Timeframe[] = ['1H', '4H', '1D', '1W', '1M'];
		for (const timeframe of timeframes) {
			h.transport.loadCandles.mockResolvedValueOnce({
				instrument: 'KRAKEN:BTC/USD',
				timeframe,
				candles: [baseCandle],
				stale: false
			});

			await h.session.select({ instrument: 'KRAKEN:BTC/USD * 3 / 2', timeframe });

			expect(h.transport.loadCandles).toHaveBeenLastCalledWith(
				expect.objectContaining({ instrument: 'KRAKEN:BTC/USD', timeframe }),
				expect.any(AbortSignal)
			);
			expect(h.live.subscribe).toHaveBeenLastCalledWith('KRAKEN:BTC/USD', timeframe);
			expect(h.snapshot).toMatchObject({
				selectedInstrument: 'KRAKEN:BTC/USD * 3 / 2',
				loadedInstrument: 'KRAKEN:BTC/USD * 3 / 2',
				loadedTimeframe: timeframe,
				candles: [
					{
						openTime: 1704067200,
						open: 150,
						high: 180,
						low: 135,
						close: 165,
						volume: 0,
						isClosed: false
					}
				]
			});

			// Live update on the underlying KRAKEN:BTC/USD updates the Forming Candle scaled by 1.5
			h.callbacks.onUpdate([
				{
					instrument: 'KRAKEN:BTC/USD',
					timeframe,
					volumeMode: timeframe === '1W' || timeframe === '1M' ? 'daily' : 'total',
					openTime: 1704067200,
					open: 100,
					high: 140,
					low: 80,
					close: 130,
					volume: 550,
					isClosed: false
				}
			]);

			expect(h.snapshot.candles[0]).toEqual({
				openTime: 1704067200,
				open: 150,
				high: 210,
				low: 120,
				close: 195,
				volume: 0,
				isClosed: false
			});
		}

		// Switching back to plain KRAKEN:BTC/USD restores unscaled OHLC and volume
		h.transport.loadCandles.mockResolvedValueOnce({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1M',
			candles: [baseCandle],
			stale: false,
			priceDecimals: 1,
			volumeDecimals: 8
		});
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '1M' });
		expect(h.snapshot).toMatchObject({
			loadedInstrument: 'KRAKEN:BTC/USD',
			candles: [baseCandle]
		});
		h.session.dispose();
	});

	it('scales archived history backfill for single-Instrument expressions', async () => {
		const backfill = vi.fn<NonNullable<MarketDataTransport['backfillHistory']>>();
		backfill.mockResolvedValueOnce({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles,
			stale: false
		});
		const h = harness(initial, backfill);
		h.session.start();

		const latest: Candle = {
			openTime: 1704153600,
			open: 200,
			high: 220,
			low: 180,
			close: 210,
			volume: 100,
			isClosed: false
		};
		const older: Candle = {
			openTime: 1704067200,
			open: 100,
			high: 120,
			low: 90,
			close: 110,
			volume: 80,
			isClosed: true
		};

		h.transport.loadCandles.mockResolvedValueOnce({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles: [latest],
			stale: false
		});
		backfill.mockResolvedValueOnce({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles: [older, latest],
			stale: false
		});

		await h.session.select({ instrument: 'KRAKEN:BTC/USD * 3 / 2', timeframe: '1D' });
		await Promise.resolve();
		await Promise.resolve();

		expect(backfill).toHaveBeenCalledWith(
			{ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' },
			expect.any(AbortSignal)
		);
		expect(h.snapshot.candles).toEqual([
			{
				openTime: 1704067200,
				open: 150,
				high: 180,
				low: 135,
				close: 165,
				volume: 0,
				isClosed: true
			},
			{
				openTime: 1704153600,
				open: 300,
				high: 330,
				low: 270,
				close: 315,
				volume: 0,
				isClosed: false
			}
		]);
		h.session.dispose();
	});

	it('restores a persisted OKX Chart Expression across region switches without substituting unavailable Instruments', async () => {
		const globalCandle: Candle = {
			openTime: 1704067200,
			open: 50000,
			high: 52000,
			low: 48000,
			close: 51000,
			volume: 20,
			isClosed: true
		};
		const eeaCandle: Candle = {
			openTime: 1704067200,
			open: 52000,
			high: 54000,
			low: 50000,
			close: 53000,
			volume: 15,
			isClosed: true
		};
		const h = harness({
			instrument: 'OKX:BTC/USDT * 3 / 2',
			timeframe: '4H',
			candles: [],
			stale: false,
			error: null,
			instruments: [],
			instrumentsStale: false
		});

		h.transport.listInstruments.mockResolvedValueOnce({
			instruments: [
				{
					id: 'OKX:BTC/USDT',
					provider: 'okx',
					assetClass: 'crypto',
					exchange: 'OKX',
					symbol: 'BTC/USDT',
					displayName: 'BTC/USDT',
					base: 'BTC',
					quote: 'USDT',
					wireSymbol: 'BTC-USDT',
					priceDecimals: 1,
					volumeDecimals: 8
				}
			],
			stale: false,
			syncedAt: 1,
			providers: { okx: { available: true, stale: false } }
		});
		h.transport.loadCandles.mockResolvedValueOnce({
			instrument: 'OKX:BTC/USDT',
			timeframe: '4H',
			candles: [globalCandle],
			stale: false
		});

		h.session.start();
		await h.session.refresh();

		expect(h.snapshot).toMatchObject({
			selectedInstrument: 'OKX:BTC/USDT * 3 / 2',
			loadedInstrument: 'OKX:BTC/USDT * 3 / 2',
			loadedTimeframe: '4H',
			unavailable: false,
			candles: [
				{
					openTime: 1704067200,
					open: 75000,
					high: 78000,
					low: 72000,
					close: 76500,
					volume: 0,
					isClosed: true
				}
			]
		});

		// Switching OKX Region reloads regional history while keeping expression identity unchanged
		h.transport.listInstruments.mockResolvedValueOnce({
			instruments: [
				{
					id: 'OKX:BTC/USDT',
					provider: 'okx',
					assetClass: 'crypto',
					exchange: 'OKX',
					symbol: 'BTC/USDT',
					displayName: 'BTC/USDT',
					base: 'BTC',
					quote: 'USDT',
					wireSymbol: 'BTC-USDT',
					priceDecimals: 1,
					volumeDecimals: 8
				}
			],
			stale: false,
			syncedAt: 2,
			providers: { okx: { available: true, stale: false } }
		});
		h.transport.loadCandles.mockResolvedValueOnce({
			instrument: 'OKX:BTC/USDT',
			timeframe: '4H',
			candles: [eeaCandle],
			stale: false
		});

		await h.session.changeOkxRegion();
		expect(h.snapshot).toMatchObject({
			selectedInstrument: 'OKX:BTC/USDT * 3 / 2',
			loadedInstrument: 'OKX:BTC/USDT * 3 / 2',
			unavailable: false,
			candles: [
				{
					openTime: 1704067200,
					open: 78000,
					high: 81000,
					low: 75000,
					close: 79500,
					volume: 0,
					isClosed: true
				}
			]
		});

		// When the constituent is unavailable in the new region, mark unavailable and never substitute
		h.transport.listInstruments.mockResolvedValueOnce({
			instruments: [],
			stale: false,
			syncedAt: 3,
			providers: { okx: { available: true, stale: false } }
		});
		h.transport.loadCandles.mockResolvedValueOnce({
			instrument: 'OKX:BTC/USDT',
			timeframe: '4H',
			candles: [eeaCandle],
			stale: true
		});

		await h.session.changeOkxRegion();
		expect(h.snapshot).toMatchObject({
			selectedInstrument: 'OKX:BTC/USDT * 3 / 2',
			loadedInstrument: 'OKX:BTC/USDT * 3 / 2',
			unavailable: true,
			status: 'stale'
		});
		h.session.dispose();
	});
});

function multiHarness(seed: MarketDataSeed = initial) {
	const transport: {
		loadCandles: ReturnType<typeof vi.fn<MarketDataTransport['loadCandles']>>;
		listInstruments: ReturnType<typeof vi.fn<MarketDataTransport['listInstruments']>>;
		backfillHistory?: MarketDataTransport['backfillHistory'];
	} = {
		loadCandles: vi.fn<MarketDataTransport['loadCandles']>(),
		listInstruments: vi
			.fn<MarketDataTransport['listInstruments']>()
			.mockResolvedValue({ instruments: [], stale: false, syncedAt: null })
	};
	const clients: Array<{
		callbacks: LiveClientCallbacks;
		live: {
			connect: ReturnType<typeof vi.fn>;
			subscribe: ReturnType<typeof vi.fn>;
			disconnect: ReturnType<typeof vi.fn>;
			getStatus: () => 'reconnecting';
		};
		activeInstrument: string | null;
		activeTimeframe: Timeframe | null;
	}> = [];
	const createLiveClient = vi.fn((options: LiveClientCallbacks) => {
		const entry = {
			callbacks: options,
			activeInstrument: null as string | null,
			activeTimeframe: null as Timeframe | null,
			live: {
				connect: vi.fn((instrument: string, timeframe: Timeframe) => {
					entry.activeInstrument = instrument;
					entry.activeTimeframe = timeframe;
				}),
				subscribe: vi.fn((instrument: string, timeframe: Timeframe) => {
					entry.activeInstrument = instrument;
					entry.activeTimeframe = timeframe;
				}),
				disconnect: vi.fn(() => {
					entry.activeInstrument = null;
					entry.activeTimeframe = null;
				}),
				getStatus: () => 'reconnecting' as const
			}
		};
		clients.push(entry);
		return entry.live;
	});
	const session = createMarketDataSession(seed, { transport, createLiveClient });
	let snapshot!: import('#lib/market/session.ts').MarketDataSnapshot;
	session.subscribe((value) => {
		snapshot = value;
	});
	return {
		session,
		transport,
		clients,
		createLiveClient,
		get snapshot() {
			return snapshot;
		},
		clientFor(instrument: string) {
			return [...clients].reverse().find((c) => c.activeInstrument === instrument);
		}
	};
}

describe('Multi-Instrument Chart Expressions in Market Data Session', () => {
	it('charts AAPL / NVDA with exact theoretical bounds, updates on either live feed, and closes only when all inputs close', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const aaplCandle: Candle = {
			openTime,
			open: 200,
			high: 220,
			low: 190,
			close: 210,
			volume: 1_000_000,
			isClosed: false
		};
		const nvdaCandle: Candle = {
			openTime,
			open: 100,
			high: 120,
			low: 90,
			close: 105,
			volume: 2_000_000,
			isClosed: false
		};

		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'NASDAQ:AAPL') {
				return Promise.resolve({
					instrument: 'NASDAQ:AAPL',
					timeframe: sel.timeframe,
					candles: [aaplCandle],
					stale: false
				});
			}
			if (sel.instrument === 'NASDAQ:NVDA') {
				return Promise.resolve({
					instrument: 'NASDAQ:NVDA',
					timeframe: sel.timeframe,
					candles: [nvdaCandle],
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected instrument ${sel.instrument}`));
		});

		await h.session.select({ instrument: 'NASDAQ:AAPL / NASDAQ:NVDA', timeframe: '1D' });

		expect(h.snapshot.loadedInstrument).toBe('NASDAQ:AAPL / NASDAQ:NVDA');
		expect(h.snapshot.candles).toEqual([
			{
				openTime,
				open: 2,
				high: 220 / 90,
				low: 190 / 120,
				close: 2,
				volume: 0,
				isClosed: false
			}
		]);

		const aaplClient = h.clientFor('NASDAQ:AAPL');
		const nvdaClient = h.clientFor('NASDAQ:NVDA');
		expect(aaplClient).toBeDefined();
		expect(nvdaClient).toBeDefined();

		// Both feeds become live
		aaplClient!.callbacks.onStatusChange?.('live');
		nvdaClient!.callbacks.onStatusChange?.('live');
		expect(h.snapshot.status).toBe('live');

		// AAPL updates and closes while NVDA is still forming -> ratio recalculates and stays forming
		aaplClient!.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				volumeMode: 'total',
				openTime,
				open: 200,
				high: 240,
				low: 190,
				close: 231,
				volume: 1_200_000,
				isClosed: true
			}
		]);
		expect(h.snapshot.candles[0]).toEqual({
			openTime,
			open: 2,
			high: 240 / 90,
			low: 190 / 120,
			close: 231 / 105,
			volume: 0,
			isClosed: false
		});

		// NVDA updates and closes -> ratio recalculates and now closes
		nvdaClient!.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:NVDA',
				timeframe: '1D',
				volumeMode: 'total',
				openTime,
				open: 100,
				high: 120,
				low: 80,
				close: 110,
				volume: 2_500_000,
				isClosed: true
			}
		]);
		expect(h.snapshot.candles[0]).toEqual({
			openTime,
			open: 2,
			high: 240 / 80,
			low: 190 / 120,
			close: 231 / 110,
			volume: 0,
			isClosed: true
		});

		h.session.dispose();
	});

	it('subscribes once per distinct Instrument for repeated references and separately for the same Pair on two Exchanges', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const candleFor = (price: number): Candle => ({
			openTime,
			open: price,
			high: price + 20,
			low: price - 10,
			close: price + 10,
			volume: 500,
			isClosed: true
		});

		h.transport.loadCandles.mockImplementation((sel) =>
			Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [candleFor(sel.instrument === 'OKX:BTC/USDT' ? 100 : 200)],
				stale: false
			})
		);

		// Repeated same Instrument: AAPL - AAPL -> 1 loadCandles call, 1 active subscription, flat at 0
		await h.session.select({ instrument: 'NASDAQ:AAPL - NASDAQ:AAPL', timeframe: '1D' });
		expect(h.transport.loadCandles).toHaveBeenCalledTimes(1);
		expect(h.clients.filter((c) => c.activeInstrument !== null)).toHaveLength(1);
		expect(h.snapshot.candles[0]).toMatchObject({ open: 0, high: 0, low: 0, close: 0 });

		// Repeated in multi-Instrument expression: AAPL / (AAPL + NVDA) -> 2 distinct loads & subscriptions
		h.transport.loadCandles.mockClear();
		await h.session.select({
			instrument: 'NASDAQ:AAPL / (NASDAQ:AAPL + NASDAQ:NVDA)',
			timeframe: '1D'
		});
		expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);
		expect(h.clients.filter((c) => c.activeInstrument !== null)).toHaveLength(2);

		// Same Pair on two Exchanges: KRAKEN:BTC/USDT / OKX:BTC/USDT -> 2 separate subscriptions
		h.transport.loadCandles.mockClear();
		await h.session.select({ instrument: 'KRAKEN:BTC/USDT / OKX:BTC/USDT', timeframe: '1D' });
		expect(h.transport.loadCandles).toHaveBeenCalledTimes(2);
		expect(h.clientFor('KRAKEN:BTC/USDT')).toBeDefined();
		expect(h.clientFor('OKX:BTC/USDT')).toBeDefined();
		expect(h.snapshot.candles[0]).toMatchObject({
			open: 200 / 100,
			close: 210 / 110,
			low: 190 / 120,
			high: 220 / 90
		});

		h.session.dispose();
	});

	it('ignores late history and live events from superseded multi-Instrument selections', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const aaplCandle: Candle = {
			openTime,
			open: 200,
			high: 220,
			low: 190,
			close: 210,
			volume: 100,
			isClosed: false
		};
		const nvdaCandle: Candle = {
			openTime,
			open: 100,
			high: 120,
			low: 90,
			close: 105,
			volume: 100,
			isClosed: false
		};
		const btcCandle: Candle = {
			openTime,
			open: 40_000,
			high: 41_000,
			low: 39_000,
			close: 40_500,
			volume: 50,
			isClosed: false
		};

		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'NASDAQ:AAPL')
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [aaplCandle],
					stale: false
				});
			if (sel.instrument === 'NASDAQ:NVDA')
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [nvdaCandle],
					stale: false
				});
			return Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [btcCandle],
				stale: false
			});
		});

		await h.session.select({ instrument: 'NASDAQ:AAPL / NASDAQ:NVDA', timeframe: '1D' });
		const oldNvdaClient = h.clientFor('NASDAQ:NVDA')!;
		expect(oldNvdaClient).toBeDefined();

		// Switch to plain KRAKEN:BTC/USD -> extra NVDA client is disconnected
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(oldNvdaClient.live.disconnect).toHaveBeenCalled();
		expect(h.snapshot.loadedInstrument).toBe('KRAKEN:BTC/USD');
		expect(h.snapshot.candles[0].close).toBe(40_500);

		// Late live update & status from retired NVDA client must be ignored
		oldNvdaClient.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:NVDA',
				timeframe: '1D',
				volumeMode: 'total',
				openTime,
				open: 100,
				high: 150,
				low: 80,
				close: 140,
				volume: 999
			}
		]);
		oldNvdaClient.callbacks.onStatusChange?.('stale');

		expect(h.snapshot.loadedInstrument).toBe('KRAKEN:BTC/USD');
		expect(h.snapshot.candles[0].close).toBe(40_500);
		expect(h.snapshot.status).not.toBe('stale');

		h.session.dispose();
	});

	it('reserves explained gap slots for AAPL / (NVDA - 100) when NVDA ranges 90-120, 90-100, or 100-120 while omitting market closures', async () => {
		const h = multiHarness();
		h.session.start();

		// Fri, Mon (90-120 gap), Tue (90-100 gap), Wed (100-120 gap), Thu (defined) — Sat/Sun omitted
		const fri = 1704412800; // 2024-01-05
		const mon = 1704672000; // 2024-01-08 (weekend omitted between fri and mon)
		const tue = 1704758400; // 2024-01-09
		const wed = 1704844800; // 2024-01-10
		const thu = 1704931200; // 2024-01-11

		const aaplCandles: Candle[] = [
			{ openTime: fri, open: 200, high: 220, low: 190, close: 210, volume: 100, isClosed: true },
			{ openTime: mon, open: 200, high: 220, low: 190, close: 210, volume: 100, isClosed: true },
			{ openTime: tue, open: 200, high: 220, low: 190, close: 210, volume: 100, isClosed: true },
			{ openTime: wed, open: 200, high: 220, low: 190, close: 210, volume: 100, isClosed: true },
			{ openTime: thu, open: 200, high: 220, low: 190, close: 210, volume: 100, isClosed: false }
		];
		const nvdaCandles: Candle[] = [
			{ openTime: fri, open: 110, high: 120, low: 105, close: 115, volume: 100, isClosed: true },
			// Interior zero: 90..120 -> denom [-10, 20]
			{ openTime: mon, open: 95, high: 120, low: 90, close: 110, volume: 100, isClosed: true },
			// Upper endpoint zero: 90..100 -> denom [-10, 0]
			{ openTime: tue, open: 92, high: 100, low: 90, close: 98, volume: 100, isClosed: true },
			// Lower endpoint zero: 100..120 -> denom [0, 20]
			{ openTime: wed, open: 105, high: 120, low: 100, close: 115, volume: 100, isClosed: true },
			// Strictly negative denom: 80..95 -> denom [-20, -5]
			{ openTime: thu, open: 90, high: 95, low: 80, close: 85, volume: 100, isClosed: false }
		];

		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'NASDAQ:AAPL')
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: aaplCandles,
					stale: false
				});
			return Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: nvdaCandles,
				stale: false
			});
		});

		await h.session.select({
			instrument: 'NASDAQ:AAPL / (NASDAQ:NVDA - 100)',
			timeframe: '1D'
		});

		const result = h.snapshot.candles;
		expect(result.map((c) => c.openTime)).toEqual([fri, mon, tue, wed, thu]);

		// Friday is defined
		expect(isGapCandle(result[0])).toBe(false);
		expect(result[0].open).toBeCloseTo(200 / 10, 10);
		expect(result[0].close).toBeCloseTo(210 / 15, 10);

		// Monday (90-120), Tuesday (90-100), Wednesday (100-120) are reserved explained gap slots
		for (const idx of [1, 2, 3]) {
			expect(isGapCandle(result[idx])).toBe(true);
			expect(result[idx].gapReason).toMatch(/denominator.*zero/i);
			expect(result[idx].isClosed).toBe(true);
			expect(result[idx].volume).toBe(0);
		}

		// Thursday is defined (negative denominator range [-20, -5])
		expect(isGapCandle(result[4])).toBe(false);
		expect(result[4].open).toBeCloseTo(200 / -10, 10);
		expect(result[4].close).toBeCloseTo(210 / -15, 10);
		expect(result[4].isClosed).toBe(false);

		// Live update widening Thursday NVDA high to 100 turns the Forming Candle into an explained gap
		const nvdaClient = h.clientFor('NASDAQ:NVDA')!;
		nvdaClient.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:NVDA',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: thu,
				open: 90,
				high: 100,
				low: 80,
				close: 95,
				volume: 150
			}
		]);
		expect(isGapCandle(h.snapshot.candles[4])).toBe(true);
		expect(h.snapshot.candles[4].gapReason).toMatch(/denominator.*zero/i);
		expect(h.snapshot.candles[4].isClosed).toBe(false);

		h.session.dispose();
	});

	it('enforces the 10-Instrument subscription budget, deduplicates repeats, rejects over-limit selections without disrupting active deliveries, and cleans up on switch and disposal', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const tenInstruments = [
			'KRAKEN:BTC/USD',
			'KRAKEN:BTC/USDT',
			'OKX:BTC/USDT',
			'KRAKEN:ETH/USD',
			'NASDAQ:AAPL',
			'NASDAQ:NVDA',
			'NYSE:BRK.B',
			'NASDAQ:MSFT',
			'NASDAQ:GOOG',
			'NASDAQ:AMZN'
		];

		h.transport.loadCandles.mockImplementation((sel) =>
			Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [
					{
						openTime,
						open: 10,
						high: 12,
						low: 8,
						close: 10,
						volume: 100,
						isClosed: false
					}
				],
				stale: false
			})
		);

		// 10 distinct Instruments (including KRAKEN:BTC/USDT and OKX:BTC/USDT counted separately) + 2 repeats = 12 terms
		const tenExprWithRepeats = `${tenInstruments.join(' + ')} + NASDAQ:AAPL + KRAKEN:BTC/USD`;
		await h.session.select({ instrument: tenExprWithRepeats, timeframe: '1D' });

		// Exactly 10 distinct history loads and 10 active live subscriptions
		expect(h.transport.loadCandles).toHaveBeenCalledTimes(10);
		const activeClientsAtTen = h.clients.filter((c) => c.activeInstrument !== null);
		expect(activeClientsAtTen).toHaveLength(10);
		expect(h.clientFor('KRAKEN:BTC/USDT')).toBeDefined();
		expect(h.clientFor('OKX:BTC/USDT')).toBeDefined();
		// 12 terms * 10 = 120
		expect(h.snapshot.candles[0].close).toBe(120);

		// Updating repeated Instrument NASDAQ:AAPL (appears twice) from 10 to 15 increases close by +10 -> 130
		const aaplClient = h.clientFor('NASDAQ:AAPL')!;
		aaplClient.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				volumeMode: 'total',
				openTime,
				open: 10,
				high: 16,
				low: 8,
				close: 15,
				volume: 150
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(130);

		// Attempting to select an over-limit 11-Instrument expression must NOT start requests or disrupt active deliveries
		h.transport.loadCandles.mockClear();
		const elevenExpr = `${tenInstruments.join(' + ')} + NASDAQ:META`;
		await h.session.select({ instrument: elevenExpr, timeframe: '1D' });
		expect(h.transport.loadCandles).not.toHaveBeenCalled();
		expect(h.snapshot.loadedInstrument).toBe(tenExprWithRepeats);
		expect(h.clients.filter((c) => c.activeInstrument !== null)).toHaveLength(10);

		// Active live delivery still updates after the rejected selection
		aaplClient.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				volumeMode: 'total',
				openTime,
				open: 10,
				high: 20,
				low: 8,
				close: 20,
				volume: 200
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(140);

		// Switching to a 2-Instrument expression releases all 9 previous extra subscriptions
		const previousExtraClients = activeClientsAtTen.slice(1);
		await h.session.select({ instrument: 'NASDAQ:AAPL / NASDAQ:NVDA', timeframe: '1D' });
		for (const retired of previousExtraClients) {
			expect(retired.live.disconnect).toHaveBeenCalled();
		}
		expect(h.clients.filter((c) => c.activeInstrument !== null)).toHaveLength(2);

		// Switching back to a 10-Instrument expression then disposing releases ALL 10 active subscriptions
		await h.session.select({ instrument: tenExprWithRepeats, timeframe: '1D' });
		const activeBeforeDispose = h.clients.filter((c) => c.activeInstrument !== null);
		expect(activeBeforeDispose).toHaveLength(10);
		h.session.dispose();
		for (const client of activeBeforeDispose) {
			expect(client.live.disconnect).toHaveBeenCalled();
		}
		expect(h.clients.filter((c) => c.activeInstrument !== null)).toHaveLength(0);
	});
});

describe('Mixed-market Chart Expression alignment and shared history', () => {
	const utc = (iso: string) => Math.floor(Date.parse(iso) / 1000);

	it('aligns BTCUSD / AAPL across all five Timeframes including US DST transitions, Monday weeks, month boundaries, and omits non-shared periods', async () => {
		const h = multiHarness();
		h.session.start();

		const makeCandle = (
			iso: string,
			open: number,
			high: number,
			low: number,
			close: number,
			isClosed = true
		): Candle => ({
			openTime: utc(iso),
			open,
			high,
			low,
			close,
			volume: 100,
			isClosed
		});

		const seriesByKey: Record<string, Candle[]> = {
			// 1H: match by UTC hour bucket across EST (14:00Z) and EDT (13:00Z); omit BTC off-hours
			'KRAKEN:BTC/USD:1H': [
				makeCandle('2025-03-07T13:00:00Z', 80_000, 81_000, 79_000, 80_500), // AAPL closed (08:00 EST)
				makeCandle('2025-03-07T14:00:00Z', 82_000, 84_000, 80_000, 83_000), // EST RTH open
				makeCandle('2025-03-10T13:00:00Z', 84_000, 86_000, 82_000, 85_000) // EDT RTH open (post spring-forward DST)
			],
			'NASDAQ:AAPL:1H': [
				makeCandle('2025-03-07T14:30:00Z', 200, 205, 198, 200), // aligns to 14:00Z UTC bucket
				makeCandle('2025-03-10T13:30:00Z', 210, 215, 205, 212.5) // aligns to 13:00Z UTC bucket
			],

			// 4H: match by UTC 4-hour bucket across EST and EDT; omit overnight BTC bucket
			'KRAKEN:BTC/USD:4H': [
				makeCandle('2025-03-07T08:00:00Z', 80_000, 81_000, 79_000, 80_500), // no AAPL bar
				makeCandle('2025-03-07T12:00:00Z', 84_000, 86_000, 82_000, 85_000),
				makeCandle('2025-03-10T12:00:00Z', 88_000, 90_000, 86_000, 89_000)
			],
			'NASDAQ:AAPL:4H': [
				makeCandle('2025-03-07T14:00:00Z', 200, 210, 190, 200), // 12:00Z UTC 4H bucket
				makeCandle('2025-03-10T13:00:00Z', 220, 225, 215, 222.5) // 12:00Z UTC 4H bucket
			],

			// 1D: Stock NY trading date (EST 05:00Z, EDT 04:00Z, fall-back EST 05:00Z) vs Pair UTC date; omit weekend
			'KRAKEN:BTC/USD:1D': [
				makeCandle('2025-03-07T00:00:00Z', 90_000, 92_000, 88_000, 91_000), // Fri (EST)
				makeCandle('2025-03-08T00:00:00Z', 91_000, 93_000, 90_000, 92_000), // Sat (missing AAPL)
				makeCandle('2025-03-09T00:00:00Z', 92_000, 94_000, 91_000, 93_000), // Sun DST spring-forward (missing AAPL)
				makeCandle('2025-03-10T00:00:00Z', 88_000, 90_000, 86_000, 89_000), // Mon (EDT)
				makeCandle('2025-11-02T00:00:00Z', 99_000, 100_000, 98_000, 99_500), // Sun DST fall-back (missing AAPL)
				makeCandle('2025-11-03T00:00:00Z', 100_000, 105_000, 95_000, 102_000) // Mon (EST)
			],
			'NASDAQ:AAPL:1D': [
				makeCandle('2025-03-07T05:00:00Z', 200, 210, 190, 200), // Fri 00:00 EST -> 2025-03-07
				makeCandle('2025-03-10T04:00:00Z', 220, 225, 215, 222.5), // Mon 00:00 EDT -> 2025-03-10
				makeCandle('2025-11-03T05:00:00Z', 250, 260, 240, 255) // Mon 00:00 EST -> 2025-11-03
			],

			// 1W: Monday-based week across EST, EDT, and a Monday-holiday week starting Tuesday
			'KRAKEN:BTC/USD:1W': [
				makeCandle('2025-01-20T00:00:00Z', 100_000, 105_000, 95_000, 102_000), // MLK week Mon UTC
				makeCandle('2025-03-10T00:00:00Z', 88_000, 92_000, 84_000, 90_000) // Post-DST Mon UTC
			],
			'NASDAQ:AAPL:1W': [
				makeCandle('2025-01-21T05:00:00Z', 200, 210, 190, 204), // Tue EST (Mon holiday) -> week of 2025-01-20
				makeCandle('2025-03-10T04:00:00Z', 220, 225, 215, 225) // Mon EDT -> week of 2025-03-10
			],

			// 1M: calendar month across EST/EDT and weekend 1st of month (Mar 1 is Sat -> AAPL starts Mar 3)
			'KRAKEN:BTC/USD:1M': [
				makeCandle('2025-01-01T00:00:00Z', 96_000, 100_000, 92_000, 98_000),
				makeCandle('2025-03-01T00:00:00Z', 84_000, 90_000, 80_000, 88_000),
				makeCandle('2025-04-01T00:00:00Z', 88_000, 92_000, 84_000, 90_000)
			],
			'NASDAQ:AAPL:1M': [
				makeCandle('2025-01-31T20:00:00Z', 200, 210, 190, 200), // Jan 31 15:00 EST -> Jan 2025 (not Feb!)
				makeCandle('2025-03-03T05:00:00Z', 210, 220, 200, 220), // First trading day of Mar -> Mar 2025
				makeCandle('2025-04-01T04:00:00Z', 220, 230, 210, 225) // Apr 1 00:00 EDT -> Apr 2025
			]
		};

		h.transport.loadCandles.mockImplementation((sel) => {
			const key = `${sel.instrument}:${sel.timeframe}`;
			return Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: seriesByKey[key] ?? [],
				stale: false
			});
		});

		const expr = 'KRAKEN:BTC/USD / NASDAQ:AAPL';

		// 1H
		await h.session.select({ instrument: expr, timeframe: '1H' });
		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([
			utc('2025-03-07T14:00:00Z'),
			utc('2025-03-10T13:00:00Z')
		]);
		expect(h.snapshot.candles[0].open).toBe(82_000 / 200);
		expect(h.snapshot.candles[1].close).toBe(85_000 / 212.5);

		// 4H
		await h.session.select({ instrument: expr, timeframe: '4H' });
		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([
			utc('2025-03-07T12:00:00Z'),
			utc('2025-03-10T12:00:00Z')
		]);
		expect(h.snapshot.candles[0].open).toBe(84_000 / 200);
		expect(h.snapshot.candles[1].open).toBe(88_000 / 220);

		// 1D (weekends & DST transitions omitted/aligned)
		await h.session.select({ instrument: expr, timeframe: '1D' });
		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([
			utc('2025-03-07T00:00:00Z'),
			utc('2025-03-10T00:00:00Z'),
			utc('2025-11-03T00:00:00Z')
		]);
		expect(h.snapshot.candles[0].open).toBe(90_000 / 200);
		expect(h.snapshot.candles[1].open).toBe(88_000 / 220);
		expect(h.snapshot.candles[2].open).toBe(100_000 / 250);

		// 1W (Monday-based week)
		await h.session.select({ instrument: expr, timeframe: '1W' });
		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([
			utc('2025-01-20T00:00:00Z'),
			utc('2025-03-10T00:00:00Z')
		]);
		expect(h.snapshot.candles[0].open).toBe(100_000 / 200);
		expect(h.snapshot.candles[1].close).toBe(90_000 / 225);

		// 1M (calendar month)
		await h.session.select({ instrument: expr, timeframe: '1M' });
		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([
			utc('2025-01-01T00:00:00Z'),
			utc('2025-03-01T00:00:00Z'),
			utc('2025-04-01T00:00:00Z')
		]);
		expect(h.snapshot.candles[0].open).toBe(96_000 / 200);
		expect(h.snapshot.candles[1].open).toBe(84_000 / 210);
		expect(h.snapshot.candles[2].open).toBe(88_000 / 220);

		h.session.dispose();
	});

	it('updates daily BTCUSD / AAPL after Apple closes, closes with Bitcoin, skips the weekend, and resumes on the next shared date across DST', async () => {
		const h = multiHarness();
		h.session.start();

		const friUtc = utc('2025-03-07T00:00:00Z');
		const friNy = utc('2025-03-07T05:00:00Z'); // EST
		const satUtc = utc('2025-03-08T00:00:00Z');
		const sunUtc = utc('2025-03-09T00:00:00Z'); // US spring-forward DST
		const monUtc = utc('2025-03-10T00:00:00Z');
		const monNy = utc('2025-03-10T04:00:00Z'); // EDT

		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:BTC/USD') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [
						{
							openTime: friUtc,
							open: 90_000,
							high: 92_000,
							low: 88_000,
							close: 91_000,
							volume: 500,
							isClosed: false
						}
					],
					stale: false
				});
			}
			return Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [
					{
						openTime: friNy,
						open: 200,
						high: 210,
						low: 195,
						close: 205,
						volume: 1_000_000,
						isClosed: false
					}
				],
				stale: false
			});
		});

		await h.session.select({ instrument: 'KRAKEN:BTC/USD / NASDAQ:AAPL', timeframe: '1D' });
		const btcClient = h.clientFor('KRAKEN:BTC/USD')!;
		const aaplClient = h.clientFor('NASDAQ:AAPL')!;

		btcClient.callbacks.onStatusChange?.('live');
		aaplClient.callbacks.onStatusChange?.('live');
		expect(h.snapshot.status).toBe('live');
		expect(h.snapshot.candles).toHaveLength(1);
		expect(h.snapshot.candles[0]).toMatchObject({
			openTime: friUtc,
			open: 90_000 / 200,
			close: 91_000 / 205,
			isClosed: false
		});

		// Apple closes for Friday at 16:00 EST (21:00 UTC) -> ratio stays forming until Bitcoin closes
		aaplClient.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: friNy,
				open: 200,
				high: 210,
				low: 195,
				close: 200,
				volume: 1_500_000,
				isClosed: true
			}
		]);
		aaplClient.callbacks.onStatusChange?.('market_closed');

		expect(h.snapshot.status).toBe('live');
		expect(h.snapshot.candles[0]).toMatchObject({
			openTime: friUtc,
			close: 91_000 / 200,
			isClosed: false
		});

		// Bitcoin keeps moving after Apple closes -> Friday ratio recalculates using Apple's close
		btcClient.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: friUtc,
				open: 90_000,
				high: 94_000,
				low: 88_000,
				close: 94_000,
				volume: 700
			}
		]);
		expect(h.snapshot.candles[0]).toMatchObject({
			openTime: friUtc,
			high: 94_000 / 195,
			close: 94_000 / 200,
			isClosed: false
		});

		// Bitcoin rolls over to Saturday & Sunday -> Friday closes, weekend is omitted (no carry-forward)
		btcClient.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: satUtc,
				open: 94_000,
				high: 95_000,
				low: 93_000,
				close: 94_500,
				volume: 200
			}
		]);
		expect(h.snapshot.candles).toHaveLength(1);
		expect(h.snapshot.candles[0]).toMatchObject({
			openTime: friUtc,
			close: 94_000 / 200,
			isClosed: true
		});

		btcClient.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: sunUtc,
				open: 94_500,
				high: 96_000,
				low: 94_000,
				close: 95_500,
				volume: 250
			}
		]);
		expect(h.snapshot.candles).toHaveLength(1);

		// Monday begins for Bitcoin (UTC), still waiting for Apple
		btcClient.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: monUtc,
				open: 96_000,
				high: 98_000,
				low: 95_000,
				close: 97_000,
				volume: 300
			}
		]);
		expect(h.snapshot.candles).toHaveLength(1);

		// Monday opens for Apple (now EDT: 04:00:00Z) -> ratio resumes on the next shared date
		aaplClient.callbacks.onStatusChange?.('live');
		aaplClient.callbacks.onUpdate([
			{
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: monNy,
				open: 200,
				high: 204,
				low: 196,
				close: 202,
				volume: 400_000,
				isClosed: false
			}
		]);
		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([friUtc, monUtc]);
		expect(h.snapshot.candles[1]).toMatchObject({
			openTime: monUtc,
			open: 96_000 / 200,
			high: 98_000 / 196,
			low: 95_000 / 204,
			close: 97_000 / 202,
			isClosed: false
		});

		h.session.dispose();
	});

	it('expands shared history as constituent backfill arrives while preserving live updates and cancels obsolete backfill on selection change', async () => {
		const h = multiHarness();
		h.session.start();

		const wedUtc = utc('2025-03-05T00:00:00Z');
		const thuUtc = utc('2025-03-06T00:00:00Z');
		const friUtc = utc('2025-03-07T00:00:00Z');
		const wedNy = utc('2025-03-05T05:00:00Z');
		const thuNy = utc('2025-03-06T05:00:00Z');
		const friNy = utc('2025-03-07T05:00:00Z');

		const backfillDeferred = deferred<CandlesResponse>();
		let backfillSignal: AbortSignal | undefined;
		const backfillHistory = vi.fn((sel: MarketSelection, signal: AbortSignal) => {
			backfillSignal = signal;
			return backfillDeferred.promise;
		});
		h.transport.backfillHistory = backfillHistory;

		// Initial load: AAPL already has Wed–Fri; Kraken BTC/USD initially only has Fri
		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:BTC/USD') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [
						{
							openTime: friUtc,
							open: 90_000,
							high: 92_000,
							low: 88_000,
							close: 91_000,
							volume: 500,
							isClosed: false
						}
					],
					stale: false
				});
			}
			if (sel.instrument === 'NASDAQ:AAPL') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [
						{
							openTime: wedNy,
							open: 190,
							high: 195,
							low: 185,
							close: 192,
							volume: 900_000,
							isClosed: true
						},
						{
							openTime: thuNy,
							open: 192,
							high: 200,
							low: 190,
							close: 198,
							volume: 950_000,
							isClosed: true
						},
						{
							openTime: friNy,
							open: 200,
							high: 205,
							low: 195,
							close: 200,
							volume: 1_000_000,
							isClosed: false
						}
					],
					stale: false
				});
			}
			return Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [
					{
						openTime: friUtc,
						open: 3_000,
						high: 3_100,
						low: 2_900,
						close: 3_050,
						volume: 400,
						isClosed: false
					}
				],
				stale: false
			});
		});

		await h.session.select({ instrument: 'KRAKEN:BTC/USD / NASDAQ:AAPL', timeframe: '1D' });
		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([friUtc]);
		expect(backfillHistory).toHaveBeenCalledTimes(1);
		expect(backfillHistory.mock.calls[0][0]).toEqual({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D'
		});
		expect(backfillSignal?.aborted).toBe(false);

		// Live tick updates Friday BTC while Kraken backfill is in flight
		const btcClient = h.clientFor('KRAKEN:BTC/USD')!;
		btcClient.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime: friUtc,
				open: 90_000,
				high: 95_000,
				low: 88_000,
				close: 94_000,
				volume: 700
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(94_000 / 200);

		// Kraken backfill arrives with Wed–Fri (including older stale Fri close) -> intersection expands to Wed–Fri while preserving live Fri!
		backfillDeferred.resolve({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1D',
			candles: [
				{
					openTime: wedUtc,
					open: 86_000,
					high: 88_000,
					low: 84_000,
					close: 87_000,
					volume: 400,
					isClosed: true
				},
				{
					openTime: thuUtc,
					open: 87_000,
					high: 90_000,
					low: 86_000,
					close: 89_000,
					volume: 450,
					isClosed: true
				},
				{
					openTime: friUtc,
					open: 90_000,
					high: 91_000,
					low: 89_000,
					close: 90_500,
					volume: 300,
					isClosed: true
				}
			],
			stale: false
		});
		await Promise.resolve();
		await Promise.resolve();

		expect(h.snapshot.candles.map((c) => c.openTime)).toEqual([wedUtc, thuUtc, friUtc]);
		expect(h.snapshot.candles[0].open).toBe(86_000 / 190);
		expect(h.snapshot.candles[1].open).toBe(87_000 / 192);
		expect(h.snapshot.candles[2].close).toBe(94_000 / 200);
		expect(h.snapshot.candles[2].isClosed).toBe(false);

		// Now switch to OKX:BTC/USDT / NASDAQ:AAPL with pending OKX backfill, then switch away -> obsolete backfill is aborted & ignored
		const okxBackfillDeferred = deferred<CandlesResponse>();
		let okxBackfillSignal: AbortSignal | undefined;
		h.transport.backfillHistory = vi.fn((sel: MarketSelection, signal: AbortSignal) => {
			if (sel.instrument === 'OKX:BTC/USDT') {
				okxBackfillSignal = signal;
				return okxBackfillDeferred.promise;
			}
			return new Promise<CandlesResponse>(() => {});
		});

		await h.session.select({ instrument: 'OKX:BTC/USDT / NASDAQ:AAPL', timeframe: '1D' });
		expect(okxBackfillSignal?.aborted).toBe(false);

		await h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
		expect(okxBackfillSignal?.aborted).toBe(true);

		// Late obsolete OKX backfill resolution must not mutate the new selection
		okxBackfillDeferred.resolve({
			instrument: 'OKX:BTC/USDT',
			timeframe: '1D',
			candles: [
				{
					openTime: wedUtc,
					open: 86_000,
					high: 88_000,
					low: 84_000,
					close: 87_000,
					volume: 400,
					isClosed: true
				}
			],
			stale: false
		});
		await Promise.resolve();
		await Promise.resolve();

		expect(h.snapshot.loadedInstrument).toBe('KRAKEN:ETH/USD');
		expect(h.snapshot.candles).toHaveLength(1);
		expect(h.snapshot.candles[0].close).toBe(3_050);

		h.session.dispose();
	});
});

describe('Chart Expression constituent feed status and failure recovery (#206)', () => {
	it('reports per-constituent statuses, aggregates least reliable status, keeps live + delayed updating, and distinguishes market_closed from failure', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const btcCandle: Candle = {
			openTime,
			open: 40_000,
			high: 41_000,
			low: 39_000,
			close: 40_000,
			volume: 100,
			isClosed: false
		};
		const aaplCandle: Candle = {
			openTime,
			open: 200,
			high: 210,
			low: 195,
			close: 200,
			volume: 1_000_000,
			isClosed: false
		};

		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:BTC/USD') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [btcCandle],
					stale: false
				});
			}
			if (sel.instrument === 'NASDAQ:AAPL') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [aaplCandle],
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected instrument ${sel.instrument}`));
		});

		await h.session.select({ instrument: 'KRAKEN:BTC/USD / NASDAQ:AAPL', timeframe: '1D' });

		const btcClient = h.clientFor('KRAKEN:BTC/USD')!;
		const aaplClient = h.clientFor('NASDAQ:AAPL')!;

		// Live + 15m delayed -> aggregate is 'delayed', both constituents exposed, updates continue
		btcClient.callbacks.onStatusChange?.('live');
		aaplClient.callbacks.onStatusChange?.('delayed');
		expect(h.snapshot.status).toBe('delayed');
		expect(h.snapshot.stale).toBe(false);
		expect(h.snapshot.constituentStatuses).toEqual([
			{
				instrument: 'KRAKEN:BTC/USD',
				status: 'live',
				stale: false,
				unavailable: false,
				error: null
			},
			{
				instrument: 'NASDAQ:AAPL',
				status: 'delayed',
				stale: false,
				unavailable: false,
				error: null
			}
		]);

		// Updates continue while one constituent is delayed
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
		expect(h.snapshot.candles[0].close).toBe(210);

		// Market closed on AAPL is distinguished from failure: aggregate stays 'live' and updates continue
		aaplClient.callbacks.onStatusChange?.('market_closed');
		expect(h.snapshot.status).toBe('live');
		expect(h.snapshot.stale).toBe(false);
		expect(h.snapshot.constituentStatuses).toEqual([
			{
				instrument: 'KRAKEN:BTC/USD',
				status: 'live',
				stale: false,
				unavailable: false,
				error: null
			},
			{
				instrument: 'NASDAQ:AAPL',
				status: 'market_closed',
				stale: false,
				unavailable: false,
				error: null
			}
		]);

		btcClient.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime,
				open: 40_000,
				high: 44_000,
				low: 39_000,
				close: 44_000,
				volume: 130,
				isClosed: false
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(220);

		// Reconnecting outranks delayed
		aaplClient.callbacks.onStatusChange?.('delayed');
		btcClient.callbacks.onStatusChange?.('reconnecting');
		expect(h.snapshot.status).toBe('reconnecting');

		// All market_closed -> market_closed
		btcClient.callbacks.onStatusChange?.('market_closed');
		aaplClient.callbacks.onStatusChange?.('market_closed');
		expect(h.snapshot.status).toBe('market_closed');

		h.session.dispose();
	});

	it('identifies an unavailable constituent, retains last successful candles as stale, pauses updates, and resumes only from complete data', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const btcCandle: Candle = {
			openTime,
			open: 40_000,
			high: 41_000,
			low: 39_000,
			close: 40_000,
			volume: 100,
			isClosed: false
		};
		const aaplCandle: Candle = {
			openTime,
			open: 200,
			high: 210,
			low: 195,
			close: 200,
			volume: 1_000_000,
			isClosed: false
		};

		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:BTC/USD') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [btcCandle],
					stale: false
				});
			}
			if (sel.instrument === 'NASDAQ:AAPL') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [aaplCandle],
					stale: false
				});
			}
			return Promise.reject(new Error(`Unexpected instrument ${sel.instrument}`));
		});

		await h.session.select({ instrument: 'KRAKEN:BTC/USD / NASDAQ:AAPL', timeframe: '1D' });
		const btcClient = h.clientFor('KRAKEN:BTC/USD')!;
		const aaplClient = h.clientFor('NASDAQ:AAPL')!;
		btcClient.callbacks.onStatusChange?.('live');
		aaplClient.callbacks.onStatusChange?.('live');
		expect(h.snapshot.candles[0].close).toBe(200);

		// AAPL live feed becomes unavailable/stale while BTC stays live
		aaplClient.callbacks.onStatusChange?.('stale');
		expect(h.snapshot.status).toBe('stale');
		expect(h.snapshot.stale).toBe(true);
		expect(h.snapshot.loadedInstrument).toBe('KRAKEN:BTC/USD / NASDAQ:AAPL');
		expect(h.snapshot.error).toContain('NASDAQ:AAPL');
		expect(h.snapshot.constituentStatuses).toEqual([
			{
				instrument: 'KRAKEN:BTC/USD',
				status: 'live',
				stale: false,
				unavailable: false,
				error: null
			},
			expect.objectContaining({
				instrument: 'NASDAQ:AAPL',
				status: 'stale',
				stale: true,
				unavailable: true
			})
		]);

		// Healthy BTC updates must be paused and cannot mutate the retained stale chart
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
				volume: 200,
				isClosed: false
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(200);

		// Partial failure on refresh: BTC succeeds, AAPL fails -> retains last chart as stale, identifies AAPL
		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:BTC/USD') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [{ ...btcCandle, close: 46_000 }],
					stale: false
				});
			}
			return Promise.reject(new Error('Alpaca feed unavailable'));
		});

		await h.session.refresh();
		expect(h.snapshot.loadedInstrument).toBe('KRAKEN:BTC/USD / NASDAQ:AAPL');
		expect(h.snapshot.candles[0].close).toBe(200);
		expect(h.snapshot.stale).toBe(true);
		expect(h.snapshot.status).toBe('stale');
		expect(h.snapshot.error).toContain('NASDAQ:AAPL');
		expect(h.snapshot.constituentStatuses).toEqual([
			{
				instrument: 'KRAKEN:BTC/USD',
				status: 'live',
				stale: false,
				unavailable: false,
				error: null
			},
			{
				instrument: 'NASDAQ:AAPL',
				status: 'stale',
				stale: true,
				unavailable: true,
				error: 'Alpaca feed unavailable'
			}
		]);

		// Complete recovery: both return fresh non-stale data -> clears stale & resumes live
		h.transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:BTC/USD') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [{ ...btcCandle, close: 46_000, high: 46_000 }],
					stale: false
				});
			}
			return Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [{ ...aaplCandle, close: 230, high: 230 }],
				stale: false
			});
		});

		await h.session.refresh();
		expect(h.snapshot.stale).toBe(false);
		expect(h.snapshot.error).toBeNull();
		expect(h.snapshot.candles[0].close).toBe(200); // 46000 / 230 = 200
		const recoveredBtc = h.clientFor('KRAKEN:BTC/USD')!;
		const recoveredAapl = h.clientFor('NASDAQ:AAPL')!;
		recoveredBtc.callbacks.onStatusChange?.('live');
		recoveredAapl.callbacks.onStatusChange?.('delayed');
		expect(h.snapshot.status).toBe('delayed');
		expect(h.snapshot.constituentStatuses).toEqual([
			{
				instrument: 'KRAKEN:BTC/USD',
				status: 'live',
				stale: false,
				unavailable: false,
				error: null
			},
			{
				instrument: 'NASDAQ:AAPL',
				status: 'delayed',
				stale: false,
				unavailable: false,
				error: null
			}
		]);

		// Live updates resume cleanly
		recoveredBtc.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				volumeMode: 'total',
				openTime,
				open: 40_000,
				high: 48_300,
				low: 39_000,
				close: 48_300,
				volume: 220,
				isClosed: false
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(210); // 48300 / 230 = 210

		h.session.dispose();
	});

	it('retains candles and identifies the failing constituent during live recovery, retries until complete data, and ignores superseded recovery completions', async () => {
		const transport = {
			loadCandles: vi.fn<MarketDataTransport['loadCandles']>(),
			listInstruments: vi
				.fn<MarketDataTransport['listInstruments']>()
				.mockResolvedValue({ instruments: [], stale: false, syncedAt: null })
		};
		const clients: Array<{
			callbacks: LiveClientCallbacks;
			activeInstrument: string | null;
			live: {
				connect: ReturnType<typeof vi.fn>;
				subscribe: ReturnType<typeof vi.fn>;
				disconnect: ReturnType<typeof vi.fn>;
				getStatus: () => 'reconnecting';
			};
		}> = [];
		const createLiveClient = vi.fn((options: LiveClientCallbacks) => {
			const entry = {
				callbacks: options,
				activeInstrument: null as string | null,
				live: {
					connect: vi.fn((instrument: string) => {
						entry.activeInstrument = instrument;
					}),
					subscribe: vi.fn((instrument: string) => {
						entry.activeInstrument = instrument;
					}),
					disconnect: vi.fn(() => {
						entry.activeInstrument = null;
					}),
					getStatus: () => 'reconnecting' as const
				}
			};
			clients.push(entry);
			return entry.live;
		});
		const session = createMarketDataSession(initial, {
			transport,
			createLiveClient,
			initialRecoveryBackoffMs: 10,
			maxRecoveryBackoffMs: 20
		});
		let snapshot!: import('#lib/market/session.ts').MarketDataSnapshot;
		session.subscribe((value) => {
			snapshot = value;
		});
		const clientFor = (instrument: string) =>
			[...clients].reverse().find((c) => c.activeInstrument === instrument);

		session.start();
		const openTime = 1704067200;
		const btcCandle: Candle = {
			openTime,
			open: 40_000,
			high: 41_000,
			low: 39_000,
			close: 40_000,
			volume: 100,
			isClosed: false
		};
		const okxCandle: Candle = {
			openTime,
			open: 20_000,
			high: 21_000,
			low: 19_000,
			close: 20_000,
			volume: 100,
			isClosed: false
		};

		transport.loadCandles.mockImplementation((sel) =>
			Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [sel.instrument === 'KRAKEN:BTC/USD' ? btcCandle : okxCandle],
				stale: false
			})
		);

		await session.select({ instrument: 'KRAKEN:BTC/USD / OKX:ETH/USD', timeframe: '1D' });
		expect(snapshot.candles[0].close).toBe(2);

		// First recovery attempt: OKX returns stale while Kraken succeeds -> retains old chart, identifies OKX
		const retryOkx = deferred<CandlesResponse>();
		let okxCalls = 0;
		transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:BTC/USD') {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [{ ...btcCandle, close: 44_000, high: 44_000 }],
					stale: false
				});
			}
			okxCalls += 1;
			if (okxCalls === 1) {
				return Promise.resolve({
					instrument: sel.instrument,
					timeframe: sel.timeframe,
					candles: [{ ...okxCandle, close: 10_000 }],
					stale: true,
					error: 'OKX upstream offline'
				});
			}
			return retryOkx.promise;
		});

		const okxClient = clientFor('OKX:ETH/USD')!;
		okxClient.callbacks.onRecoveryRequired?.({ reason: 'delivery_failure' });
		await vi.waitFor(() => {
			expect(snapshot.stale).toBe(true);
			expect(snapshot.error).toContain('OKX:ETH/USD');
		});
		// Retained last successful ratio (2), not overwritten by stale 44000/10000 = 4.4
		expect(snapshot.candles[0].close).toBe(2);
		expect(snapshot.constituentStatuses).toEqual([
			expect.objectContaining({
				instrument: 'KRAKEN:BTC/USD',
				stale: false,
				unavailable: false,
				error: null
			}),
			{
				instrument: 'OKX:ETH/USD',
				status: 'stale',
				stale: true,
				unavailable: true,
				error: 'OKX upstream offline'
			}
		]);

		// Backoff retry kicks off; complete data resolves -> resumes with fresh ratio 44000/22000 = 2
		await vi.waitFor(() => {
			expect(okxCalls).toBe(2);
		});
		retryOkx.resolve({
			instrument: 'OKX:ETH/USD',
			timeframe: '1D',
			candles: [{ ...okxCandle, close: 22_000, high: 22_000, volume: 150 }],
			stale: false
		});
		await vi.waitFor(() => {
			expect(snapshot.stale).toBe(false);
			expect(snapshot.error).toBeNull();
		});
		expect(snapshot.candles[0].close).toBe(2);

		// Start another recovery, then switch away before it finishes -> late recovery cannot overwrite new chart
		const lateRecovery = deferred<CandlesResponse>();
		transport.loadCandles.mockImplementation((sel) => {
			if (sel.instrument === 'KRAKEN:ETH/USD') {
				return Promise.resolve({
					instrument: 'KRAKEN:ETH/USD',
					timeframe: sel.timeframe,
					candles: [{ ...okxCandle, close: 3_000 }],
					stale: false
				});
			}
			return lateRecovery.promise;
		});
		clientFor('OKX:ETH/USD')!.callbacks.onRecoveryRequired?.({ reason: 'overflow' });
		await session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
		lateRecovery.reject(new Error('late failure from old expression'));
		await Promise.resolve();
		expect(snapshot.loadedInstrument).toBe('KRAKEN:ETH/USD');
		expect(snapshot.candles[0].close).toBe(3_000);
		expect(snapshot.stale).toBe(false);

		session.dispose();
	});

	it('identifies provider-specific unavailable constituents on disconnectProvider and catalog removal', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const candleFor = (close: number): Candle => ({
			openTime,
			open: close,
			high: close + 10,
			low: close - 10,
			close,
			volume: 100,
			isClosed: false
		});

		h.transport.loadCandles.mockImplementation((sel) =>
			Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [candleFor(sel.instrument === 'KRAKEN:BTC/USD' ? 40_000 : 200)],
				stale: false
			})
		);

		await h.session.select({ instrument: 'KRAKEN:BTC/USD / NASDAQ:AAPL', timeframe: '1D' });
		h.clientFor('KRAKEN:BTC/USD')!.callbacks.onStatusChange?.('live');
		h.clientFor('NASDAQ:AAPL')!.callbacks.onStatusChange?.('delayed');
		expect(h.snapshot.candles[0].close).toBe(200);

		// Clearing Alpaca credentials marks only the Alpaca constituent unavailable while retaining candles
		h.session.disconnectProvider('Configure Alpaca to continue.', 'provider_unavailable', 'alpaca');
		expect(h.snapshot.stale).toBe(true);
		expect(h.snapshot.status).toBe('stale');
		expect(h.snapshot.candles[0].close).toBe(200);
		expect(h.snapshot.constituentStatuses).toEqual([
			expect.objectContaining({
				instrument: 'KRAKEN:BTC/USD',
				unavailable: false,
				error: null
			}),
			{
				instrument: 'NASDAQ:AAPL',
				status: 'stale',
				stale: true,
				unavailable: true,
				error: 'Configure Alpaca to continue.'
			}
		]);

		// Reconnecting restores both constituents cleanly
		await h.session.reconnectProvider();
		expect(h.snapshot.stale).toBe(false);
		expect(h.snapshot.error).toBeNull();
		expect(h.snapshot.constituentStatuses.every((c) => !c.unavailable && !c.stale)).toBe(true);

		h.session.dispose();
	});

	it('recovers automatically when a constituent emits initial stale before reaching live or delayed', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const candleFor = (close: number): Candle => ({
			openTime,
			open: close,
			high: close + 10,
			low: close - 10,
			close,
			volume: 100,
			isClosed: false
		});

		let loadCount = 0;
		h.transport.loadCandles.mockImplementation((sel) => {
			loadCount += 1;
			const btcClose = loadCount > 2 ? 42_000 : 40_000;
			return Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [candleFor(sel.instrument === 'KRAKEN:BTC/USD' ? btcClose : 200)],
				stale: false
			});
		});

		await h.session.select({ instrument: 'KRAKEN:BTC/USD / NASDAQ:AAPL', timeframe: '1D' });
		expect(h.snapshot.candles[0].close).toBe(200);

		// NASDAQ:AAPL emits stale BEFORE ever reaching live/delayed
		h.clientFor('KRAKEN:BTC/USD')!.callbacks.onStatusChange?.('live');
		h.clientFor('NASDAQ:AAPL')!.callbacks.onStatusChange?.('stale');

		expect(h.snapshot.stale).toBe(true);
		expect(h.snapshot.status).toBe('stale');
		expect(h.snapshot.constituentStatuses).toEqual([
			expect.objectContaining({ instrument: 'KRAKEN:BTC/USD', stale: false, unavailable: false }),
			expect.objectContaining({ instrument: 'NASDAQ:AAPL', stale: true, unavailable: true })
		]);

		// Later NASDAQ:AAPL transitions to delayed -> must automatically trigger recovery,
		// reload complete history, clear constituentIssues and state.stale, and resume live updates
		h.clientFor('NASDAQ:AAPL')!.callbacks.onStatusChange?.('delayed');

		await vi.waitFor(() => {
			expect(h.snapshot.stale).toBe(false);
			expect(h.snapshot.error).toBeNull();
			expect(h.snapshot.candles[0].close).toBe(210); // 42000 / 200
		});
		expect(h.snapshot.constituentStatuses.every((c) => !c.stale && !c.unavailable)).toBe(true);

		// Live updates resume automatically without manual Retry
		h.clientFor('KRAKEN:BTC/USD')!.callbacks.onStatusChange?.('live');
		h.clientFor('NASDAQ:AAPL')!.callbacks.onStatusChange?.('delayed');
		h.clientFor('KRAKEN:BTC/USD')!.callbacks.onUpdate([
			{
				instrument: 'KRAKEN:BTC/USD',
				timeframe: '1D',
				openTime,
				open: 42_000,
				high: 44_000,
				low: 41_990,
				close: 44_000,
				volume: 120,
				volumeMode: 'total'
			}
		]);
		expect(h.snapshot.candles[0].close).toBe(220); // 44000 / 200

		h.session.dispose();
	});

	it('preserves state.unavailable across cross-provider catalog confirmations when another Exchange constituent is missing', async () => {
		const h = multiHarness();
		h.session.start();

		const openTime = 1704067200;
		const candleFor = (close: number): Candle => ({
			openTime,
			open: close,
			high: close + 10,
			low: close - 10,
			close,
			volume: 100,
			isClosed: false
		});

		h.transport.loadCandles.mockImplementation((sel) =>
			Promise.resolve({
				instrument: sel.instrument,
				timeframe: sel.timeframe,
				candles: [candleFor(sel.instrument === 'KRAKEN:MISSING/USD' ? 100 : 50_000)],
				stale: false
			})
		);

		const krakenCatalog = deferred<InstrumentsResponse>();
		const okxCatalog = deferred<InstrumentsResponse>();
		const alpacaCatalog = deferred<InstrumentsResponse>();
		h.transport.listInstruments.mockImplementation((_signal, provider) => {
			if (provider === 'kraken') return krakenCatalog.promise;
			if (provider === 'okx') return okxCatalog.promise;
			return alpacaCatalog.promise;
		});

		await h.session.select({ instrument: 'KRAKEN:MISSING/USD / OKX:BTC/USDT', timeframe: '1D' });
		void h.session.refreshInstruments();

		// Kraken confirms KRAKEN:MISSING/USD is NOT in its catalog
		krakenCatalog.resolve({
			instruments: [
				{
					id: 'KRAKEN:BTC/USD',
					symbol: 'BTC/USD',
					exchange: 'KRAKEN',
					provider: 'kraken',
					assetClass: 'crypto',
					base: 'BTC',
					quote: 'USD',
					displayName: 'BTC/USD',
					wireSymbol: 'BTC/USD',
					priceDecimals: 1,
					volumeDecimals: 4
				}
			],
			stale: false,
			syncedAt: Date.now(),
			providers: { kraken: { available: true, stale: false } }
		});
		await vi.waitFor(() => {
			expect(h.snapshot.unavailable).toBe(true);
		});

		// OKX then confirms OKX:BTC/USDT IS present -> must NOT clear state.unavailable!
		okxCatalog.resolve({
			instruments: [
				{
					id: 'OKX:BTC/USDT',
					symbol: 'BTC/USDT',
					exchange: 'OKX',
					provider: 'okx',
					assetClass: 'crypto',
					base: 'BTC',
					quote: 'USDT',
					displayName: 'BTC/USDT',
					wireSymbol: 'BTC/USDT',
					priceDecimals: 1,
					volumeDecimals: 4
				}
			],
			stale: false,
			syncedAt: Date.now(),
			providers: { okx: { available: true, stale: false } }
		});
		alpacaCatalog.resolve({
			instruments: [],
			stale: false,
			syncedAt: Date.now(),
			providers: { alpaca: { available: true, stale: false } }
		});
		await vi.waitFor(() => {
			expect(h.snapshot.loadingInstruments).toBe(false);
		});

		expect(h.snapshot.unavailable).toBe(true);
		expect(h.snapshot.status).toBe('stale');
		expect(h.snapshot.constituentStatuses).toEqual([
			expect.objectContaining({
				instrument: 'KRAKEN:MISSING/USD',
				unavailable: true,
				stale: true
			}),
			expect.objectContaining({
				instrument: 'OKX:BTC/USDT',
				unavailable: false,
				stale: false
			})
		]);

		h.session.dispose();
	});
});
