import { describe, expect, it, vi } from 'vitest';
import type { KrakenLiveClientOptions } from '#lib/live/krakenWs.ts';
import {
	createMarketDataSession,
	type MarketDataHttp,
	type MarketDataSeed
} from '#lib/market/session.ts';
import type { Candle } from '#lib/types/market.ts';

const candles: Candle[] = [
	{ openTime: 1704067200, open: 100, high: 110, low: 90, close: 105, volume: 1000, isClosed: false }
];
const initial = {
	pair: 'BTC/USD',
	timeframe: '1D' as const,
	candles,
	stale: false,
	error: null,
	priceDecimals: 1,
	pairs: [],
	pairsStale: false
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
function payload(pair = 'ETH/USD', timeframe = '4H', close = 200) {
	return { pair, timeframe, candles: [{ ...candles[0], close }], stale: false };
}

function harness(seed: MarketDataSeed = initial) {
	const http = {
		candles: vi.fn<MarketDataHttp['candles']>(),
		pairs: vi.fn<MarketDataHttp['pairs']>()
	};
	let callbacks: Pick<KrakenLiveClientOptions, 'onUpdate' | 'onStatusChange'>;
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
		const json = vi.fn(() => Promise.resolve(payload('ETH/USD', '1D')));
		h.http.candles
			.mockReturnValueOnce(obsolete.promise)
			.mockResolvedValueOnce(response(payload('DOGE/USD')));
		const first = h.session.select({ pair: 'ETH/USD', timeframe: '1D' });
		await h.session.select({ pair: 'DOGE/USD', timeframe: '4H' });
		obsolete.resolve({ ok: true, json });
		await first;
		expect(json).not.toHaveBeenCalled();
		expect(h.snapshot).toMatchObject({
			loadedPair: 'DOGE/USD',
			loadedTimeframe: '4H',
			loadingPair: false
		});
	});

	it('preserves displayed Candles during a Timeframe load, including its loaded live updates on failure', async () => {
		const h = harness();
		h.session.start();
		const result = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(result.promise);
		const pending = h.session.select({ pair: 'BTC/USD', timeframe: '4H' });
		expect(h.snapshot).toMatchObject({
			selectedTimeframe: '4H',
			loadedTimeframe: '1D',
			candles,
			loadingPair: false,
			loadingTimeframe: '4H'
		});
		h.callbacks.onUpdate([{ ...candles[0], pair: 'BTC/USD', intervalMinutes: 1440, close: 109 }]);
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
		const pending = h.session.select({ pair: 'ETH/USD', timeframe: '4H' });
		h.session.dispose();
		const disposed = h.snapshot;
		result.reject(new Error('late offline'));
		await pending;
		expect(h.snapshot).toBe(disposed);
	});

	it('updates only the loaded Pair and Timeframe while selection is pending and subscribes after loading', async () => {
		const h = harness();
		h.session.start();
		const next = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(next.promise);
		const pending = h.session.select({ pair: 'ETH/USD', timeframe: '4H', priceDecimals: 2 });
		h.callbacks.onUpdate([
			{ ...candles[0], pair: 'ETH/USD', intervalMinutes: 240, close: 999 },
			{ ...candles[0], pair: 'BTC/USD', intervalMinutes: 240, close: 888 },
			{ ...candles[0], pair: 'BTC/USD', intervalMinutes: 1440, close: 108 }
		]);
		expect(h.snapshot).toMatchObject({
			selectedPair: 'ETH/USD',
			selectedTimeframe: '4H',
			loadedPair: 'BTC/USD',
			loadedTimeframe: '1D',
			candles: [{ ...candles[0], close: 108 }]
		});
		expect(h.live.subscribe).not.toHaveBeenCalled();
		next.resolve(response(payload()));
		await pending;
		expect(h.live.subscribe).toHaveBeenLastCalledWith('ETH/USD', '4H');
		h.callbacks.onUpdate([
			{ ...candles[0], pair: 'BTC/USD', intervalMinutes: 1440, close: 999 },
			{ ...candles[0], pair: 'ETH/USD', intervalMinutes: 240, close: 210 }
		]);
		expect(h.snapshot.candles[0].close).toBe(210);
	});
	it('rolls daily live updates into UTC months with baseline volume and resets on loaded identity changes', async () => {
		const h = harness({ ...initial, timeframe: '1M' });
		h.session.start();
		const daily = {
			...candles[0],
			pair: 'BTC/USD',
			intervalMinutes: 1440,
			openTime: 1705276800,
			volume: 80,
			close: 108
		};
		h.callbacks.onUpdate([daily]);
		expect(h.snapshot.candles[0]).toMatchObject({ openTime: 1704067200, volume: 1000, close: 108 });
		h.callbacks.onUpdate([{ ...daily, volume: 90 }]);
		expect(h.snapshot.candles[0].volume).toBe(1010);
		h.http.candles.mockResolvedValueOnce(response(payload('ETH/USD', '1M')));
		await h.session.select({ pair: 'ETH/USD', timeframe: '1M' });
		h.callbacks.onUpdate([{ ...daily, pair: 'ETH/USD', volume: 500 }]);
		expect(h.snapshot.candles[0].volume).toBe(1000);
		h.callbacks.onUpdate([{ ...daily, pair: 'ETH/USD', volume: 510 }]);
		expect(h.snapshot.candles[0].volume).toBe(1010);
	});
	it('resets monthly baselining when catalog metadata changes the loaded wire identity', async () => {
		const h = harness({ ...initial, timeframe: '1M' });
		h.session.start();
		const daily = { ...candles[0], pair: 'BTC/USD', intervalMinutes: 1440, volume: 80 };
		h.callbacks.onUpdate([daily]);
		h.http.pairs.mockResolvedValueOnce(
			response({
				pairs: [{ displayName: 'BTC/USD', wsSymbol: 'XBT/USD', priceDecimals: 3 }],
				stale: false
			})
		);
		await h.session.ensurePairsLoaded();
		h.callbacks.onUpdate([{ ...daily, pair: 'XBT/USD', volume: 100 }]);
		expect(h.snapshot.candles[0].volume).toBe(1000);
		expect(h.snapshot.priceDecimals).toBe(1);
	});
	it('preserves REST staleness precedence over live connection status until fresh REST recovery', async () => {
		const h = harness({ ...initial, stale: true });
		h.session.start();
		h.callbacks.onStatusChange?.('live');
		expect(h.snapshot).toMatchObject({ connectionStatus: 'live', status: 'stale' });
		h.http.candles.mockResolvedValueOnce(response(payload('BTC/USD')));
		await h.session.select({ pair: 'BTC/USD', timeframe: '4H' });
		expect(h.snapshot.status).toBe('live');
		h.callbacks.onStatusChange?.('reconnecting');
		expect(h.snapshot.status).toBe('reconnecting');
	});
	it('uses late metadata for the Pair that finishes loading after the catalog', async () => {
		const h = harness({ ...initial, priceDecimals: undefined });
		const next = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(next.promise);
		const pending = h.session.select({ pair: 'ETH/USD', timeframe: '4H' });
		h.http.pairs.mockResolvedValueOnce(
			response({
				pairs: [{ displayName: 'ETH/USD', wsSymbol: 'ETH/USD', priceDecimals: 4 }],
				stale: false
			})
		);
		await h.session.ensurePairsLoaded();
		next.resolve(response(payload()));
		await pending;
		expect(h.snapshot.priceDecimals).toBe(4);
	});
	it('loads the catalog lazily, deduplicates opens, backfills precision and wire identity, and keeps populated catalogs', async () => {
		const h = harness({ ...initial, priceDecimals: undefined });
		const catalog = deferred<ReturnType<typeof response>>();
		h.http.pairs.mockReturnValueOnce(catalog.promise);
		h.session.start();
		expect(h.http.pairs).not.toHaveBeenCalled();
		const pending = h.session.ensurePairsLoaded();
		await h.session.ensurePairsLoaded();
		expect(h.http.pairs).toHaveBeenCalledTimes(1);
		expect(h.snapshot.loadingPairs).toBe(true);
		catalog.resolve(
			response({
				pairs: [{ displayName: 'BTC/USD', wsSymbol: 'XBT/USD', priceDecimals: 3 }],
				stale: false
			})
		);
		await pending;
		expect(h.snapshot).toMatchObject({
			priceDecimals: 3,
			loadingPairs: false,
			pairsStale: false,
			pairsError: null
		});
		expect(h.live.subscribe).toHaveBeenLastCalledWith('XBT/USD', '1D');
		await h.session.ensurePairsLoaded();
		expect(h.http.pairs).toHaveBeenCalledTimes(1);
	});
	it.each(['HTTP', 'network', 'JSON'])(
		'marks a %s catalog failure stale and retries on reopening the empty switcher',
		async (kind) => {
			const h = harness();
			if (kind === 'HTTP') h.http.pairs.mockResolvedValueOnce(response({}, false));
			if (kind === 'network') h.http.pairs.mockRejectedValueOnce(new Error('offline'));
			if (kind === 'JSON')
				h.http.pairs.mockResolvedValueOnce({
					ok: true,
					json: () => Promise.reject(new Error('invalid JSON'))
				});
			await h.session.ensurePairsLoaded();
			expect(h.snapshot).toMatchObject({
				pairs: [],
				pairsStale: true,
				loadingPairs: false,
				error: null
			});
			expect(h.snapshot.pairsError).toBeTruthy();
			h.http.pairs.mockResolvedValueOnce(response({ pairs: [], stale: false }));
			await h.session.ensurePairsLoaded();
			expect(h.http.pairs).toHaveBeenCalledTimes(2);
			expect(h.snapshot).toMatchObject({
				pairsStale: false,
				pairsError: null,
				loadingPairs: false
			});
		}
	);
	it.each(['success', 'failure'])(
		'ignores late catalog JSON %s and aborts the request after disposal',
		async (outcome) => {
			const h = harness();
			const json = deferred<unknown>();
			h.http.pairs.mockResolvedValueOnce({ ok: true, json: () => json.promise });
			const pending = h.session.ensurePairsLoaded();
			await Promise.resolve();
			h.session.dispose();
			const disposed = h.snapshot;
			expect(h.http.pairs.mock.calls[0][0].aborted).toBe(true);
			if (outcome === 'success') json.resolve({ pairs: [], stale: false });
			else json.reject(new Error('late parse failure'));
			await pending;
			expect(h.snapshot).toBe(disposed);
		}
	);
	it.each(['same Pair', 'another Pair', 'Pair then Timeframe'])(
		'retains Candles only for the displayed Pair on failure: %s',
		async (mode) => {
			const h = harness();
			if (mode === 'Pair then Timeframe') {
				h.http.candles.mockReturnValueOnce(new Promise(() => {}));
				void h.session.select({ pair: 'ETH/USD', timeframe: '1D' });
			}
			h.http.candles.mockResolvedValueOnce(response({ error: 'Kraken unavailable' }, false));
			const pair = mode === 'same Pair' ? 'BTC/USD' : 'ETH/USD';
			await h.session.select({ pair, timeframe: '4H', priceDecimals: 2 });
			expect(h.snapshot).toMatchObject({
				selectedPair: pair,
				selectedTimeframe: '4H',
				loadedPair: pair,
				loadedTimeframe: mode === 'same Pair' ? '1D' : '4H',
				candles: mode === 'same Pair' ? candles : [],
				error: 'Kraken unavailable',
				stale: true,
				loadingPair: false,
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
			const first = h.session.select({ pair: 'ETH/USD', timeframe: '1D' });
			await Promise.resolve();
			void h.session.select({ pair: 'DOGE/USD', timeframe: '4H' });
			const current = h.snapshot;
			if (kind === 'network') old.reject(new Error('old network failure'));
			else json.reject(new Error('old parse failure'));
			await first;
			expect(h.snapshot).toBe(current);
			expect(h.snapshot).toMatchObject({
				loadingPair: true,
				selectedPair: 'DOGE/USD',
				error: null
			});
			h.session.dispose();
		}
	);
	it('retries failures and different loaded identities, deduplicates pending targets, and skips a successfully loaded target', async () => {
		const h = harness();
		h.http.candles.mockRejectedValueOnce(new Error('offline'));
		await h.session.select({ pair: 'BTC/USD', timeframe: '4H' });
		const retry = deferred<ReturnType<typeof response>>();
		h.http.candles.mockReturnValueOnce(retry.promise);
		const pending = h.session.select({ pair: 'BTC/USD', timeframe: '4H' });
		await h.session.select({ pair: 'BTC/USD', timeframe: '4H' });
		expect(h.http.candles).toHaveBeenCalledTimes(2);
		retry.resolve(response(payload('BTC/USD')));
		await pending;
		await h.session.select({ pair: 'BTC/USD', timeframe: '4H' });
		expect(h.http.candles).toHaveBeenCalledTimes(2);
		expect(h.snapshot.error).toBeNull();
		expect(h.snapshot.loadedTimeframe).toBe('4H');
	});
	it('clears an initial server error after recovery on the same selection', async () => {
		const h = harness({ ...initial, error: 'initial failure', stale: true });
		h.http.candles.mockResolvedValueOnce(response(payload('BTC/USD', '1D')));
		await h.session.select({ pair: 'BTC/USD', timeframe: '1D' });
		expect(h.snapshot).toMatchObject({ error: null, stale: false, loadedPair: 'BTC/USD' });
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
			const pending = h.session.select({ pair: 'ETH/USD', timeframe: '4H' });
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
		const first = h.session.select({ pair: 'ETH/USD', timeframe: '1D', priceDecimals: 2 });
		await Promise.resolve();
		expect(h.snapshot).toMatchObject({
			selectedPair: 'ETH/USD',
			loadedPair: 'BTC/USD',
			loadingPair: true,
			candles
		});
		const second = h.session.select({ pair: 'ETH/USD', timeframe: '4H', priceDecimals: 2 });
		expect(h.http.candles.mock.calls[0][1].aborted).toBe(true);
		newer.resolve(response(payload()));
		await second;
		const latest = h.snapshot;
		oldJson.resolve(payload('ETH/USD', '1D', 300));
		await first;
		expect(h.snapshot).toBe(latest);
		expect(h.snapshot).toMatchObject({
			selectedPair: 'ETH/USD',
			selectedTimeframe: '4H',
			loadedPair: 'ETH/USD',
			loadedTimeframe: '4H',
			loadingPair: false,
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
		expect(h.live.connect).toHaveBeenCalledWith('BTC/USD', '1D');
		h.callbacks.onStatusChange?.('live');
		expect(h.snapshot.status).toBe('live');
		h.session.dispose();
		const disposed = h.snapshot;
		h.callbacks.onStatusChange?.('stale');
		h.callbacks.onUpdate([{ pair: 'BTC/USD', intervalMinutes: 1440, ...candles[0], close: 109 }]);
		h.session.start();
		await h.session.select({ pair: 'ETH/USD', timeframe: '4H' });
		await h.session.ensurePairsLoaded();
		h.session.dispose();
		expect(h.snapshot).toBe(disposed);
		expect(h.live.disconnect).toHaveBeenCalledTimes(1);
		expect(h.createLiveClient).toHaveBeenCalledTimes(1);
		expect(h.http.candles).not.toHaveBeenCalled();
		expect(h.http.pairs).not.toHaveBeenCalled();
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
			pairs: vi.fn<MarketDataHttp['pairs']>()
		};
		const createLiveClient = vi.fn();
		const session = createMarketDataSession(initial, { http, createLiveClient });
		const snapshots: unknown[] = [];
		const unsubscribe = session.subscribe((value) => snapshots.push(value));
		expect(snapshots).toEqual([
			expect.objectContaining({
				selectedPair: 'BTC/USD',
				loadedPair: 'BTC/USD',
				selectedTimeframe: '1D',
				loadedTimeframe: '1D',
				candles,
				error: null
			})
		]);
		expect(http.candles).not.toHaveBeenCalled();
		expect(http.pairs).not.toHaveBeenCalled();
		expect(createLiveClient).not.toHaveBeenCalled();
		unsubscribe();
	});
});
