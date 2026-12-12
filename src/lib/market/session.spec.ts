import { describe, expect, it, vi } from 'vitest';
import type { LiveClientCallbacks } from '#lib/live/client.ts';
import {
	createMarketDataSession,
	type MarketDataHttp,
	type MarketDataSeed
} from '#lib/market/session.ts';
import type { Candle, Timeframe } from '#lib/types/market.ts';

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
function response(payload: unknown, ok = true) {
	return { ok, json: () => Promise.resolve(payload) };
}
function payload(instrument = 'KRAKEN:ETH/USD', timeframe: Timeframe = '4H', close = 200) {
	return { instrument, timeframe, candles: [{ ...candles[0], close }], stale: false };
}

function harness(seed: MarketDataSeed = initial) {
	const http = {
		candles: vi.fn<MarketDataHttp['candles']>(),
		instruments: vi.fn<MarketDataHttp['instruments']>()
	};
	let callbacks: Pick<LiveClientCallbacks, 'onUpdate' | 'onStatusChange'>;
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
	const session = createMarketDataSession(seed, { http, createLiveClient });
	let snapshot!: import('#lib/market/session.ts').MarketDataSnapshot;
	session.subscribe((value) => {
		snapshot = value;
	});
	return {
		session,
		http,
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
	it('does not parse an obsolete HTTP response even when cancellation is ignored', async () => {
		const h = harness();
		const obsolete = deferred<ReturnType<typeof response>>();
		const json = vi.fn(() => Promise.resolve(payload('KRAKEN:ETH/USD', '1D')));
		h.http.candles
			.mockReturnValueOnce(obsolete.promise)
			.mockResolvedValueOnce(response(payload('KRAKEN:DOGE/USD')));
		const first = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
		await h.session.select({ instrument: 'KRAKEN:DOGE/USD', timeframe: '4H' });
		obsolete.resolve({ ok: true, json });
		await first;
		expect(json).not.toHaveBeenCalled();
		expect(h.snapshot).toMatchObject({
			loadedInstrument: 'KRAKEN:DOGE/USD',
			loadedTimeframe: '4H',
			loadingInstrument: false
		});
	});

	it('preserves displayed Candles during a Timeframe load, including its loaded live updates on failure', async () => {
		const h = harness();
		h.session.start();
		const result = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(result.promise);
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
		const result = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(result.promise);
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
		const next = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(next.promise);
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
		next.resolve(response(payload()));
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
		h.http.candles.mockResolvedValueOnce(response(payload('KRAKEN:ETH/USD', '1M')));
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
		const result = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(result.promise);
		const pending = h.session.select({ instrument: initial.instrument, timeframe: '1M' });
		h.callbacks.onUpdate([{ ...daily, volume: 100 }]);
		expect(h.snapshot.candles[0].volume).toBe(1020);
		result.resolve(
			response({
				instrument: initial.instrument,
				timeframe: '1M',
				candles: [{ ...candles[0], volume: 2000 }],
				stale: false
			})
		);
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
		h.http.candles.mockRejectedValueOnce(new Error('offline'));
		await h.session.select({ instrument: initial.instrument, timeframe: '4H' });
		h.callbacks.onUpdate([{ ...daily, volume: 100 }]);
		expect(h.snapshot).toMatchObject({ loadedTimeframe: '1M', stale: true, error: 'offline' });
		expect(h.snapshot.candles[0].volume).toBe(1020);
	});
	it('preserves REST staleness precedence over live connection status until fresh REST recovery', async () => {
		const h = harness({ ...initial, stale: true });
		h.session.start();
		h.callbacks.onStatusChange?.('live');
		expect(h.snapshot).toMatchObject({ connectionStatus: 'live', status: 'stale' });
		h.http.candles.mockResolvedValueOnce(response(payload('KRAKEN:BTC/USD')));
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		expect(h.snapshot.status).toBe('live');
		h.callbacks.onStatusChange?.('reconnecting');
		expect(h.snapshot.status).toBe('reconnecting');
	});
	it('uses late metadata for the Instrument that finishes loading after the catalog', async () => {
		const h = harness({ ...initial, priceDecimals: undefined });
		const next = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(next.promise);
		const pending = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
		h.http.instruments.mockResolvedValueOnce(
			response({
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
				stale: false
			})
		);
		await h.session.ensureInstrumentsLoaded();
		next.resolve(response(payload()));
		await pending;
		expect(h.snapshot.priceDecimals).toBe(4);
	});
	it('loads the catalog lazily, deduplicates opens, backfills precision, and keeps populated catalogs', async () => {
		const h = harness({ ...initial, priceDecimals: undefined });
		const catalog = deferred<ReturnType<typeof response>>();
		h.http.instruments.mockReturnValueOnce(catalog.promise);
		h.session.start();
		expect(h.http.instruments).not.toHaveBeenCalled();
		const pending = h.session.ensureInstrumentsLoaded();
		await h.session.ensureInstrumentsLoaded();
		expect(h.http.instruments).toHaveBeenCalledTimes(1);
		expect(h.snapshot.loadingInstruments).toBe(true);
		catalog.resolve(
			response({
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
				stale: false
			})
		);
		await pending;
		expect(h.snapshot).toMatchObject({
			priceDecimals: 3,
			loadingInstruments: false,
			instrumentsStale: false,
			instrumentsError: null
		});
		await h.session.ensureInstrumentsLoaded();
		expect(h.http.instruments).toHaveBeenCalledTimes(1);
	});
	it.each(['HTTP', 'network', 'JSON'])(
		'marks a %s catalog failure stale and retries on reopening the empty switcher',
		async (kind) => {
			const h = harness();
			if (kind === 'HTTP') h.http.instruments.mockResolvedValueOnce(response({}, false));
			if (kind === 'network') h.http.instruments.mockRejectedValueOnce(new Error('offline'));
			if (kind === 'JSON')
				h.http.instruments.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.reject(new Error('invalid JSON'))
				});
			await h.session.ensureInstrumentsLoaded();
			expect(h.snapshot).toMatchObject({
				instruments: [],
				instrumentsStale: true,
				loadingInstruments: false,
				error: null
			});
			expect(h.snapshot.instrumentsError).toBeTruthy();
			h.http.instruments.mockResolvedValueOnce(response({ instruments: [], stale: false }));
			await h.session.ensureInstrumentsLoaded();
			expect(h.http.instruments).toHaveBeenCalledTimes(2);
			expect(h.snapshot).toMatchObject({
				instrumentsStale: false,
				instrumentsError: null,
				loadingInstruments: false
			});
		}
	);
	it.each(['success', 'failure'])(
		'ignores late catalog JSON %s and aborts the request after disposal',
		async (outcome) => {
			const h = harness();
			const json = deferred<unknown>();
			h.http.instruments.mockResolvedValueOnce({ ok: true, json: () => json.promise });
			const pending = h.session.ensureInstrumentsLoaded();
			await Promise.resolve();
			h.session.dispose();
			const disposed = h.snapshot;
			expect(h.http.instruments.mock.calls[0][0].aborted).toBe(true);
			if (outcome === 'success') json.resolve({ instruments: [], stale: false });
			else json.reject(new Error('late parse failure'));
			await pending;
			expect(h.snapshot).toBe(disposed);
		}
	);
	it.each(['same Instrument', 'another Instrument', 'Instrument then Timeframe'])(
		'retains Candles only for the displayed Instrument on failure: %s',
		async (mode) => {
			const h = harness();
			if (mode === 'Instrument then Timeframe') {
				h.http.candles.mockReturnValueOnce(new Promise(() => {}));
				void h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
			}
			h.http.candles.mockResolvedValueOnce(response({ error: 'Upstream unavailable' }, false));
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
	it.each(['network', 'JSON'])(
		'ignores obsolete %s errors and completion while a newer target is pending',
		async (kind) => {
			const h = harness();
			const old = deferred<ReturnType<typeof response>>();
			const json = deferred<unknown>();
			h.http.candles
				.mockReturnValueOnce(
					kind === 'network' ? old.promise : Promise.resolve({ ok: true, json: () => json.promise })
				)
				.mockReturnValueOnce(new Promise(() => {}));
			const first = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '1D' });
			await Promise.resolve();
			void h.session.select({ instrument: 'KRAKEN:DOGE/USD', timeframe: '4H' });
			const current = h.snapshot;
			if (kind === 'network') old.reject(new Error('old network failure'));
			else json.reject(new Error('old parse failure'));
			await first;
			expect(h.snapshot).toBe(current);
			expect(h.snapshot).toMatchObject({
				loadingInstrument: true,
				selectedInstrument: 'KRAKEN:DOGE/USD',
				error: null
			});
			h.session.dispose();
		}
	);
	it('retries failures and different loaded identities, deduplicates pending targets, and skips a successfully loaded target', async () => {
		const h = harness();
		h.http.candles.mockRejectedValueOnce(new Error('offline'));
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		const retry = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(retry.promise);
		const pending = h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		expect(h.http.candles).toHaveBeenCalledTimes(2);
		retry.resolve(response(payload('KRAKEN:BTC/USD')));
		await pending;
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '4H' });
		expect(h.http.candles).toHaveBeenCalledTimes(2);
		expect(h.snapshot.error).toBeNull();
		expect(h.snapshot.loadedTimeframe).toBe('4H');
	});
	it('clears an initial server error after recovery on the same selection', async () => {
		const h = harness({ ...initial, error: 'initial failure', stale: true });
		h.http.candles.mockResolvedValueOnce(response(payload('KRAKEN:BTC/USD', '1D')));
		await h.session.select({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(h.snapshot).toMatchObject({
			error: null,
			stale: false,
			loadedInstrument: 'KRAKEN:BTC/USD'
		});
	});
	it.each(['network', 'JSON'])(
		'aborts pending Candles and ignores late %s work after disposal',
		async (kind) => {
			const h = harness();
			const result = deferred<ReturnType<typeof response>>();
			const json = deferred<unknown>();
			h.http.candles.mockReturnValueOnce(
				kind === 'network'
					? result.promise
					: Promise.resolve({ ok: true, json: () => json.promise })
			);
			const pending = h.session.select({ instrument: 'KRAKEN:ETH/USD', timeframe: '4H' });
			await Promise.resolve();
			h.session.dispose();
			const disposed = h.snapshot;
			expect(h.http.candles.mock.calls[0][1].aborted).toBe(true);
			if (kind === 'network') result.resolve(response(payload()));
			else json.resolve(payload());
			await pending;
			expect(h.snapshot).toBe(disposed);
		}
	);
	it('acknowledges selection immediately, aborts its predecessor, and ignores obsolete JSON completion', async () => {
		const h = harness();
		const oldJson = deferred<unknown>();
		const newer = deferred<ReturnType<typeof response>>();
		h.http.candles
			.mockResolvedValueOnce({ ok: true, json: () => oldJson.promise })
			.mockReturnValueOnce(newer.promise);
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
		expect(h.http.candles.mock.calls[0][1].aborted).toBe(true);
		newer.resolve(response(payload()));
		await second;
		const latest = h.snapshot;
		oldJson.resolve(payload('KRAKEN:ETH/USD', '1D', 300));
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
		expect(h.http.candles).not.toHaveBeenCalled();
		expect(h.http.instruments).not.toHaveBeenCalled();
	});
	it('cannot start a session disposed before startup', () => {
		const h = harness();
		h.session.dispose();
		h.session.start();
		expect(h.createLiveClient).not.toHaveBeenCalled();
	});
	it('publishes server-loaded Candles immediately without HTTP or live activity', () => {
		const http = {
			candles: vi.fn<MarketDataHttp['candles']>(),
			instruments: vi.fn<MarketDataHttp['instruments']>()
		};
		const createLiveClient = vi.fn();
		const session = createMarketDataSession(initial, { http, createLiveClient });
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
		expect(http.candles).not.toHaveBeenCalled();
		expect(http.instruments).not.toHaveBeenCalled();
		expect(createLiveClient).not.toHaveBeenCalled();
		unsubscribe();
	});

	it('propagates delayed and market_closed statuses while REST staleness overrides all live statuses', async () => {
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

		// REST stale response overrides market_closed / delayed / live / reconnecting
		h.http.candles.mockResolvedValueOnce(
			response({
				instrument: 'NASDAQ:AAPL',
				timeframe: '4H',
				candles,
				stale: true,
				error: 'Upstream unavailable'
			})
		);
		await h.session.select({ instrument: 'NASDAQ:AAPL', timeframe: '4H' });
		expect(h.snapshot.stale).toBe(true);
		expect(h.snapshot.status).toBe('stale');

		for (const next of ['live', 'delayed', 'market_closed', 'reconnecting'] as const) {
			h.callbacks.onStatusChange?.(next);
			expect(h.snapshot.connectionStatus).toBe(next);
			expect(h.snapshot.status).toBe('stale');
		}

		// Fresh REST load restores live status
		h.callbacks.onStatusChange?.('delayed');
		h.http.candles.mockResolvedValueOnce(
			response({
				instrument: 'NASDAQ:AAPL',
				timeframe: '1D',
				candles,
				stale: false
			})
		);
		await h.session.select({ instrument: 'NASDAQ:AAPL', timeframe: '1D' });
		expect(h.snapshot.stale).toBe(false);
		expect(h.snapshot.status).toBe('delayed');
	});
});
