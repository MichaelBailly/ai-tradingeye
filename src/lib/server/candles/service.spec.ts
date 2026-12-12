import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createCandleService } from './service';

const DAY_SECONDS = 86400;
const BASE_TIME = 1704067200; // 2024-01-01T00:00:00Z

function makeOhlcTuple(openTime: number, basePrice: number) {
	return [
		openTime,
		basePrice.toFixed(1),
		(basePrice + 500).toFixed(1),
		(basePrice - 300).toFixed(1),
		(basePrice + 200).toFixed(1),
		(basePrice + 100).toFixed(1),
		'1234.5',
		1000
	];
}

function makeKrakenResponse(rows: unknown[], last: number, status = 200): Response {
	return new Response(
		JSON.stringify({
			error: [],
			result: {
				XXBTZUSD: rows,
				last
			}
		}),
		{
			status,
			headers: { 'content-type': 'application/json' }
		}
	);
}

describe('CandleService (SQLite cache + Kraken HTTP seam)', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('fetches BTC/USD 1D Candles, persists closed Candles, and returns merged series with Forming Candle', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const t0 = BASE_TIME;
		const t1 = BASE_TIME + DAY_SECONDS;
		const t2 = BASE_TIME + 2 * DAY_SECONDS;

		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeKrakenResponse(
					[makeOhlcTuple(t0, 42000), makeOhlcTuple(t1, 43000), makeOhlcTuple(t2, 44000)],
					t1
				)
			);

		const service = createCandleService({ db, fetch: mockFetch });
		const response = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });

		expect(response.instrument).toBe('KRAKEN:BTC/USD');
		expect(response.timeframe).toBe('1D');
		expect(response.stale).toBe(false);
		expect(response.candles).toHaveLength(3);
		expect(response.candles.map((c) => c.openTime)).toEqual([t0, t1, t2]);
		expect(response.candles.map((c) => c.isClosed)).toEqual([true, true, false]);
	});

	it('accumulates closed Candles in SQLite beyond Kraken 720-candle window without duplicates', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		// First fetch: 720 closed candles (day 0..719) + 1 forming candle (day 720)
		const firstRows = Array.from({ length: 721 }, (_, i) =>
			makeOhlcTuple(BASE_TIME + i * DAY_SECONDS, 30000 + i * 10)
		);
		const firstLast = BASE_TIME + 719 * DAY_SECONDS;

		// Second fetch: Kraken window shifted forward by 50 days (day 50..769 closed + day 770 forming)
		const secondRows = Array.from({ length: 721 }, (_, i) =>
			makeOhlcTuple(BASE_TIME + (50 + i) * DAY_SECONDS, 30000 + (50 + i) * 10)
		);
		const secondLast = BASE_TIME + 769 * DAY_SECONDS;

		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(makeKrakenResponse(firstRows, firstLast))
			.mockResolvedValueOnce(makeKrakenResponse(secondRows, secondLast));

		const service = createCandleService({ db, fetch: mockFetch });

		const first = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(first.candles).toHaveLength(721);

		const second = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(second.stale).toBe(false);
		expect(second.candles).toHaveLength(771);
		expect(second.candles[0]?.openTime).toBe(BASE_TIME);
		expect(second.candles[769]?.openTime).toBe(BASE_TIME + 769 * DAY_SECONDS);
		expect(second.candles[769]?.isClosed).toBe(true);
		expect(second.candles[770]?.openTime).toBe(BASE_TIME + 770 * DAY_SECONDS);
		expect(second.candles[770]?.isClosed).toBe(false);
	});

	it('falls back to cached closed SQLite Candles with stale=true when Kraken REST fails', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const t0 = BASE_TIME;
		const t1 = BASE_TIME + DAY_SECONDS;
		const t2 = BASE_TIME + 2 * DAY_SECONDS;

		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeKrakenResponse(
					[makeOhlcTuple(t0, 42000), makeOhlcTuple(t1, 43000), makeOhlcTuple(t2, 44000)],
					t1
				)
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ error: ['EAPI:Rate limit exceeded'] }), { status: 429 })
			);

		const service = createCandleService({ db, fetch: mockFetch });

		// Seed cache
		await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });

		// Trigger failure -> should serve the 2 closed cached candles marked stale
		const fallback = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(fallback.stale).toBe(true);
		expect(fallback.error).toMatch(/429/);
		expect(fallback.candles).toHaveLength(2);
		expect(fallback.candles.map((c) => c.openTime)).toEqual([t0, t1]);
		expect(fallback.candles.every((c) => c.isClosed)).toBe(true);
	});

	it('rethrows when Kraken REST fails and SQLite cache is empty', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('network down'));
		const service = createCandleService({ db, fetch: mockFetch });

		await expect(
			service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' })
		).rejects.toThrow(/network down/);
	});

	it('serves 1H, 4H, 1D, and 1W from Kraken with isolated SQLite caching per (pair, timeframe)', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const cases = [
			{ timeframe: '1H' as const, interval: '60', step: 3600, basePrice: 41000 },
			{ timeframe: '4H' as const, interval: '240', step: 14400, basePrice: 42000 },
			{ timeframe: '1D' as const, interval: '1440', step: 86400, basePrice: 43000 },
			{ timeframe: '1W' as const, interval: '10080', step: 604800, basePrice: 44000 }
		];

		const requestedIntervals: string[] = [];
		const mockFetch = vi.fn<typeof fetch>().mockImplementation((input) => {
			const rawUrl =
				typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const url = new URL(rawUrl);
			const interval = url.searchParams.get('interval') ?? '';
			requestedIntervals.push(interval);
			const match = cases.find((c) => c.interval === interval)!;
			const t0 = BASE_TIME;
			const t1 = BASE_TIME + match.step;
			return Promise.resolve(
				makeKrakenResponse(
					[makeOhlcTuple(t0, match.basePrice), makeOhlcTuple(t1, match.basePrice + 100)],
					t0
				)
			);
		});

		const service = createCandleService({ db, fetch: mockFetch });

		for (const c of cases) {
			const res = await service.getCandles({
				instrument: 'KRAKEN:BTC/USD',
				timeframe: c.timeframe
			});
			expect(res.timeframe).toBe(c.timeframe);
			expect(res.stale).toBe(false);
			expect(res.candles).toHaveLength(2);
			expect(res.candles[0]?.open).toBe(c.basePrice);
			expect(res.candles[1]?.openTime - res.candles[0].openTime).toBe(c.step);
		}

		expect(requestedIntervals).toEqual(['60', '240', '1440', '10080']);

		// Verify each timeframe cache is isolated when Kraken later fails
		mockFetch.mockRejectedValue(new Error('upstream down'));
		for (const c of cases) {
			const cached = await service.getCandles({
				instrument: 'KRAKEN:BTC/USD',
				timeframe: c.timeframe
			});
			expect(cached.stale).toBe(true);
			expect(cached.candles).toHaveLength(1);
			expect(cached.candles[0]?.open).toBe(c.basePrice);
		}
	});

	it('synthesizes 1M Candles by rolling up 1D Candles into UTC calendar months and preserves stale fallback', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const jan1 = Date.UTC(2024, 0, 1) / 1000;
		const jan15 = Date.UTC(2024, 0, 15) / 1000;
		const feb1 = Date.UTC(2024, 1, 1) / 1000;
		const feb10 = Date.UTC(2024, 1, 10) / 1000;

		const rows = [
			[jan1, '42000.0', '44000.0', '41500.0', '43000.0', '42500.0', '100.0', 50],
			[jan15, '43000.0', '49000.0', '40500.0', '45500.0', '44000.0', '250.5', 80],
			[feb1, '45500.0', '47000.0', '45000.0', '46500.0', '46000.0', '120.0', 40],
			[feb10, '46500.0', '51000.0', '46200.0', '50500.0', '48000.0', '80.0', 30]
		];

		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(makeKrakenResponse(rows, feb1))
			.mockRejectedValueOnce(new Error('Kraken offline'));

		const service = createCandleService({ db, fetch: mockFetch });
		const monthly = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1M' });

		// Requested 1D (interval=1440) from Kraken
		const firstArg = mockFetch.mock.calls[0]?.[0];
		const rawCalledUrl =
			typeof firstArg === 'string'
				? firstArg
				: firstArg instanceof URL
					? firstArg.href
					: firstArg.url;
		const calledUrl = new URL(rawCalledUrl);
		expect(calledUrl.searchParams.get('interval')).toBe('1440');

		expect(monthly.instrument).toBe('KRAKEN:BTC/USD');
		expect(monthly.timeframe).toBe('1M');
		expect(monthly.stale).toBe(false);
		expect(monthly.candles).toEqual([
			{
				openTime: jan1,
				open: 42000,
				high: 49000,
				low: 40500,
				close: 45500,
				volume: 350.5,
				isClosed: true
			},
			{
				openTime: feb1,
				open: 45500,
				high: 51000,
				low: 45000,
				close: 50500,
				volume: 200,
				isClosed: false
			}
		]);

		// Stale fallback rolls up cached closed 1D candles
		const staleMonthly = await service.getCandles({
			instrument: 'KRAKEN:BTC/USD',
			timeframe: '1M'
		});
		expect(staleMonthly.timeframe).toBe('1M');
		expect(staleMonthly.stale).toBe(true);
		expect(staleMonthly.candles).toHaveLength(2);
		expect(staleMonthly.candles[1]?.close).toBe(46500);
		expect(staleMonthly.candles[1]?.isClosed).toBe(true);
	});

	it('serves fresh SQLite cache without calling Kraken again within TTL when closed history is up to date', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const t0 = BASE_TIME;
		const t1 = BASE_TIME + DAY_SECONDS;
		const t2 = BASE_TIME + 2 * DAY_SECONDS; // current UTC day bucket
		let currentNowMs = (t2 + 3600) * 1000;

		const mockFetch = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeKrakenResponse(
					[makeOhlcTuple(t0, 42000), makeOhlcTuple(t1, 43000), makeOhlcTuple(t2, 44000)],
					t1
				)
			)
			.mockResolvedValueOnce(
				makeKrakenResponse([makeOhlcTuple(t1, 43000), makeOhlcTuple(t2, 44500)], t1)
			);

		const service = createCandleService({
			db,
			fetch: mockFetch,
			now: () => currentNowMs,
			cacheTtlMs: 30_000
		});

		const first = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(first.candles).toHaveLength(3);
		expect(mockFetch).toHaveBeenCalledTimes(1);

		// Within TTL (10s later): served directly from SQLite cache + forming candle without Kraken HTTP call
		currentNowMs += 10_000;
		const cachedHit = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(cachedHit.stale).toBe(false);
		expect(cachedHit.candles).toHaveLength(3);
		expect(cachedHit.candles[2]?.openTime).toBe(t2);
		expect(cachedHit.candles[2]?.isClosed).toBe(false);

		// 1M also benefits from fresh 1D cache without calling Kraken
		const monthlyHit = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1M' });
		expect(mockFetch).toHaveBeenCalledTimes(1);
		expect(monthlyHit.stale).toBe(false);
		expect(monthlyHit.candles).toHaveLength(1);

		// Past TTL (35s after initial sync): fetches again from Kraken
		currentNowMs += 25_000;
		const refreshed = await service.getCandles({ instrument: 'KRAKEN:BTC/USD', timeframe: '1D' });
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(refreshed.stale).toBe(false);
		expect(refreshed.candles[2]?.open).toBe(44500);
	});
});
