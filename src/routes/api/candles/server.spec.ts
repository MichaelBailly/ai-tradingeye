import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '#lib/server/db/factory.ts';
import { createCandleService } from '#lib/server/candles/service.ts';
import { handleGetCandles } from './handler';

describe('GET /api/candles handler', () => {
	const openClients: Array<{ close: () => void }> = [];

	afterEach(() => {
		while (openClients.length > 0) {
			openClients.pop()?.close();
		}
	});

	it('defaults to BTC/USD and 1D when query parameters are omitted', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: [],
					result: {
						XXBTZUSD: [[1704067200, '42000', '44000', '41500', '43500', '43000', '1500', 1000]],
						last: 1704067200
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
		);

		const service = createCandleService({ db, fetch: mockFetch });
		const response = await handleGetCandles(new URL('http://localhost/api/candles'), service);

		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			pair: string;
			timeframe: string;
			stale: boolean;
			candles: Array<{ openTime: number }>;
		};
		expect(body.pair).toBe('BTC/USD');
		expect(body.timeframe).toBe('1D');
		expect(body.stale).toBe(false);
		expect(body.candles).toHaveLength(1);
	});

	it('returns 400 for unsupported timeframe query parameter', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const service = createCandleService({ db, fetch: vi.fn<typeof fetch>() });
		const response = await handleGetCandles(
			new URL('http://localhost/api/candles?pair=BTC/USD&tf=5m'),
			service
		);

		expect(response.status).toBe(400);
	});

	it('returns 502 when upstream fails and no cached candles exist', async () => {
		const { db, client } = createDb(':memory:');
		openClients.push(client);

		const mockFetch = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('Kraken unreachable'));
		const service = createCandleService({ db, fetch: mockFetch });
		const response = await handleGetCandles(
			new URL('http://localhost/api/candles?pair=BTC/USD&tf=1D'),
			service
		);

		expect(response.status).toBe(502);
		const body = (await response.json()) as { error: string };
		expect(body.error).toMatch(/Kraken unreachable/);
	});
});
