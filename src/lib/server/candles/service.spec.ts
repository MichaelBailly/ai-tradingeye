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
		const response = await service.getCandles({ pair: 'BTC/USD', timeframe: '1D' });

		expect(response.pair).toBe('BTC/USD');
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

		const first = await service.getCandles({ pair: 'BTC/USD', timeframe: '1D' });
		expect(first.candles).toHaveLength(721);

		const second = await service.getCandles({ pair: 'BTC/USD', timeframe: '1D' });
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
		await service.getCandles({ pair: 'BTC/USD', timeframe: '1D' });

		// Trigger failure -> should serve the 2 closed cached candles marked stale
		const fallback = await service.getCandles({ pair: 'BTC/USD', timeframe: '1D' });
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

		await expect(service.getCandles({ pair: 'BTC/USD', timeframe: '1D' })).rejects.toThrow(
			/network down/
		);
	});
});
